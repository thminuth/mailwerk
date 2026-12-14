import dotenv from 'dotenv';
import { Ollama } from 'ollama';
import { ChatOllama } from '@langchain/ollama';
import { ChatMistralAI } from '@langchain/mistralai';
import { ChatOpenAI } from '@langchain/openai';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { StringOutputParser } from '@langchain/core/output_parsers';
import { HumanMessage, SystemMessage, BaseMessage } from '@langchain/core/messages';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';

dotenv.config();

function parsePositiveIntEnv(raw: string | undefined, fallback: number): number {
	const value = Number(raw);
	return Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback;
}

// Hard cap per Ollama response. Without this, a model that never emits EOS
// can generate until the client timeout and keep the GPU runner busy.
const OLLAMA_MAX_TOKENS = parsePositiveIntEnv(process.env.OLLAMA_MAX_TOKENS, 1024);
const OLLAMA_NUM_CTX = parsePositiveIntEnv(process.env.OLLAMA_NUM_CTX, 8192);

function maxPredict(override?: number): number {
	if (typeof override === 'number' && override > 0) {
		return Math.min(Math.trunc(override), OLLAMA_MAX_TOKENS);
	}
	return OLLAMA_MAX_TOKENS;
}

// Modell-Konfiguration basierend auf dem Projektstand
export type ModelProvider = 'ollama' | 'mistral' | 'openrouter' | 'gemini';

export interface ModelConfig {
	name: string; // Modell-Name (z.B. 'qwen3:1.7b', 'mistral-large-latest')
	provider: ModelProvider;
	stream: boolean;
	keepAlive?: string | number; // Only for Ollama
	options?: {
		num_ctx?: number;
		top_p?: number;
		temperature?: number;
		num_predict?: number;
	};
}

export type ModelRole = 'translation' | 'analyzing';

export const MODEL_REGISTRY: Record<ModelRole, ModelConfig> = {
	// 1. Übersetzung: Translategemma (Lokal) oder Mistral (Cloud)
	translation: {
		name: process.env.MODEL_TRANSLATION || 'translategemma:latest',
		provider: (process.env.PROVIDER_TRANSLATION as ModelProvider) || 'ollama',
		stream: false,
		keepAlive: -1,
		options: {
			num_ctx: OLLAMA_NUM_CTX,
			top_p: 0.7,
			temperature: 0,
			num_predict: OLLAMA_MAX_TOKENS,
		},
	},

	// 2. Analyse: Qwen 3 1.7b (Lokal) oder OpenRouter (Cloud)
	analyzing: {
		name: process.env.MODEL_ANALYSIS || 'batiai/gemma4-e2b:q4',
		provider: (process.env.PROVIDER_ANALYSIS as ModelProvider) || 'ollama',
		stream: false,
		keepAlive: -1,
		options: {
			temperature: 0.1,
			top_p: 0.2,
			num_ctx: OLLAMA_NUM_CTX,
			num_predict: OLLAMA_MAX_TOKENS,
		},
	},
};

export function getModelConfig(role: ModelRole): ModelConfig {
	const config = MODEL_REGISTRY[role];
	if (!config) {
		throw new Error(`Model configuration for role "${role}" not found`);
	}
	return config;
}

/**
 * Effective Ollama output cap (num_predict) applied to every chat/generate call.
 * Callers (e.g. the document analyzer) use it to size chunked LLM requests so a
 * single response can never be cut off mid-JSON.
 */
export function getMaxPredictTokens(): number {
	return OLLAMA_MAX_TOKENS;
}

// Native Ollama client — used ONLY for GPU management (ps, preload, unload)
// LangChain has no equivalent for keep_alive=0 unloading or ps() inspection.
const nativeClient = new Ollama({
	host: process.env.OLLAMA_BASE_URL || 'http://localhost:11434',
	fetch: (url, init) => {
		const headers = new Headers(init?.headers);
		if (process.env.OLLAMA_API_KEY) {
			headers.set('Authorization', `Bearer ${process.env.OLLAMA_API_KEY}`);
		}
		return fetch(url, { ...init, headers, signal: AbortSignal.timeout(300_000) });
	}, // 5 min timeout
});

/**
 * Creates a LangChain chat model instance based on the provider.
 */
function createLangChainModel(role: ModelRole, overrideOptions?: { temperature?: number; format?: string }): BaseChatModel {
	const config = getModelConfig(role);
	const temperature = overrideOptions?.temperature ?? config.options?.temperature ?? 0.1;

	switch (config.provider) {
		case 'ollama':
			return new ChatOllama({
				baseUrl: process.env.OLLAMA_BASE_URL || 'http://localhost:11434',
				model: config.name,
				temperature,
				numCtx: config.options?.num_ctx,
				topP: config.options?.top_p,
				numPredict: config.options?.num_predict,
				keepAlive: config.keepAlive,
				format: overrideOptions?.format as any,
				think: false,
				headers: process.env.OLLAMA_API_KEY ? { Authorization: `Bearer ${process.env.OLLAMA_API_KEY}` } : undefined,
			});

		case 'mistral': {
			const maxTokens = parsePositiveIntEnv(process.env.MISTRAL_MAX_TOKENS, 0);
			return new ChatMistralAI({
				modelName: config.name,
				apiKey: process.env.MISTRAL_API_KEY,
				temperature,
				...(maxTokens > 0 ? { maxTokens } : {}),
			});
		}

		case 'openrouter': {
			const maxTokens = parsePositiveIntEnv(process.env.OPENROUTER_MAX_TOKENS, 0);
			return new ChatOpenAI({
				modelName: config.name,
				openAIApiKey: process.env.OPENROUTER_API_KEY,
				temperature,
				...(maxTokens > 0 ? { maxTokens } : {}),
				configuration: {
					baseURL: 'https://openrouter.ai/api/v1',
				},
			});
		}

		case 'gemini': {
			const maxOutputTokens = parsePositiveIntEnv(
				process.env.GEMINI_MAX_TOKENS,
				config.options?.num_predict ?? 0
			);
			return new ChatGoogleGenerativeAI({
				model: config.name,
				apiKey: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY,
				temperature,
				// Gemini rejects non-positive values (our Ollama config uses -1 for "unlimited").
				...(maxOutputTokens > 0 ? { maxOutputTokens } : {}),
				topP: config.options?.top_p,
			});
		}

		default:
			throw new Error(`Unsupported provider: ${config.provider}`);
	}
}

/**
 * Entlädt ALLE aktuell in Ollama geladenen Modelle aus dem GPU-Speicher.
 * Nutzt /api/ps um alle laufenden Modelle zu finden (nicht nur Registry-Einträge).
 */
async function unloadAllModels(): Promise<void> {
	console.log('🧹 Entlade alle aktuell geladenen Modelle aus GPU...');

	try {
		// Ollama client.ps() liefert alle aktuell geladenen Modelle
		const running = await nativeClient.ps();

		if (!running.models || running.models.length === 0) {
			console.log('ℹ️ Keine Modelle im GPU geladen. Nichts zu entladen.');
			return;
		}

		console.log(`📋 ${running.models.length} Modell(e) gefunden: ${running.models.map((m) => m.name).join(', ')}`);

		await Promise.allSettled(
			running.models.map(async (model) => {
				try {
					await nativeClient.generate({
						model: model.name,
						prompt: '',
						keep_alive: '0s', // 0 = sofort entladen
						options: { num_predict: 1 },
					});
					console.log(`🗑️ "${model.name}" aus GPU entladen.`);
				} catch (err: unknown) {
					const msg = err instanceof Error ? err.message : String(err);
					console.warn(`⚠️ Entladen von "${model.name}" fehlgeschlagen:`, msg);
				}
			}),
		);

		console.log('✅ Alle Modelle entladen.');
	} catch (err: unknown) {
		const msg = err instanceof Error ? err.message : String(err);
		console.warn('⚠️ Fehler beim Abrufen laufender Modelle:', msg);
	}
}

/**
 * Preloads a single model into GPU memory by sending an empty generate request.
 * Uses native client because LangChain has no preload/warm-up concept.
 */
async function preloadModel(role: ModelRole): Promise<void> {
	const config = getModelConfig(role);

	// Preloading only makes sense for local Ollama models
	if (config.provider !== 'ollama') {
		console.log(`ℹ️ Skip preloading for cloud provider "${config.provider}" (${role})`);
		return;
	}

	console.log(`⏳ Preloading "${role}" roles model: (${config.name})...`);
	try {
		await nativeClient.generate({
			model: config.name,
			prompt: '',
			keep_alive: config.keepAlive,
			options: {
				num_ctx: config.options?.num_ctx,
				temperature: config.options?.temperature,
				num_predict: maxPredict(config.options?.num_predict),
			},
			...({ think: false } as any),
		});
		console.log(`✅ "${role}" (${config.name}) in GPU geladen.`);
	} catch (error: unknown) {
		const msg = error instanceof Error ? error.message : String(error);
		console.error(`❌ Fehler beim Preloading von "${role}" (${config.name}):`, msg);
	}
}

/**
 * Preloads ALL configured models into GPU sequentially.
 * Call this once at application startup.
 */
export async function preloadAllModels(): Promise<void> {
	const roles: ModelRole[] = ['translation', 'analyzing'];
	const ollamaRoles = roles.filter((role) => getModelConfig(role).provider === 'ollama');

	if (ollamaRoles.length === 0) {
		console.log('ℹ️ Keine Ollama-Modelle konfiguriert. Preloading übersprungen.');
		return;
	}

	// Check if Ollama is local or remote/cloud
	const url = process.env.OLLAMA_BASE_URL || 'http://localhost:11434';
	const isLocal = url.includes('localhost') || url.includes('127.0.0.1') || url.includes('192.168.') || url.includes('10.') || url.includes('172.');
	
	if (!isLocal) {
		console.log(`ℹ️ Remote Ollama Cloud (${url}) erkannt. Preloading & Unloading wird übersprungen.`);
		return;
	}

	// 1. Erstmal sauber machen (optional, aber empfohlen)
	await unloadAllModels();

	console.log('🚀 Starte Preloading (Sequenziell)...');

	// Paralleles Preloading: alle Modelle gleichzeitig laden,
	// damit Ollama beide im VRAM hält (OLLAMA_MAX_LOADED_MODELS muss >= Anzahl Modelle sein).
	// Deduplizieren: wenn translation und analyzing dasselbe Modell verwenden, nur einmal laden
	const seenModels = new Set<string>();
	for (const role of roles) {
		const config = getModelConfig(role);
		if (config.provider !== 'ollama') continue;
		if (seenModels.has(config.name)) {
			console.log(`ℹ️ Skip duplicate preload: "${role}" (${config.name}) already loaded.`);
			continue;
		}
		seenModels.add(config.name);
		await preloadModel(role);
		await new Promise((resolve) => setTimeout(resolve, 3000));
	}

	// Pause damit Ollama beide Modelle stabil registriert hat
	await new Promise((resolve) => setTimeout(resolve, 3000));

	// 3. Abschluss-Check
	try {
		const finalStatus = await nativeClient.ps();
		console.log(`\n✅ Preloading fertig. ${finalStatus.models.length} Modelle im VRAM.`);
		finalStatus.models.forEach((m) => console.log(`   - ${m.name} (${m.size_vram / 1024 / 1024 / 1024} GB)`));
	} catch (error: unknown) {
		const msg = error instanceof Error ? error.message : String(error);
		console.warn('⚠️ Abschluss-Check für Ollama nicht möglich:', msg);
	}
}

/**
 * Generate text using a specific model role.
 * Ollama: uses native client with keep_alive=-1 (matches backup behavior).
 * Cloud: uses LangChain.
 */
export async function generate(
	role: ModelRole,
	prompt: string,
	options?: Partial<{ temperature: number; numPredict: number; format?: string }>,
): Promise<string> {
	const config = getModelConfig(role);

	if (config.provider === 'ollama') {
		const res = await (nativeClient.generate({
			model: config.name,
			prompt,
			format: options?.format as any,
			keep_alive: -1,
			options: {
				temperature: options?.temperature ?? config.options?.temperature,
				num_predict: maxPredict(options?.numPredict),
				num_ctx: config.options?.num_ctx,
			},
			...({ think: false } as any),
		}) as any);
		return res.response;
	}

	// Cloud providers via LangChain
	const llm = createLangChainModel(role, { temperature: options?.temperature, format: options?.format });
	const outputParser = new StringOutputParser();
	const result = await llm.pipe(outputParser).invoke([new HumanMessage(prompt)]);
	return result;
}

/**
 * Chat with a specific model role (supports system + user messages).
 * Ollama: uses native client with keep_alive=-1 (matches backup behavior).
 * Cloud: uses LangChain.
 */
export async function chat(
	role: ModelRole,
	messages: { role: string; content: string }[],
	options?: Partial<{ temperature: number; format: string }>,
): Promise<string> {
	const config = getModelConfig(role);

	if (config.provider === 'ollama') {
		const res = await (nativeClient.chat({
			model: config.name,
			messages: messages.map((m) => ({ role: m.role as any, content: m.content })),
			format: options?.format as any,
			keep_alive: -1,
			options: {
				temperature: options?.temperature ?? config.options?.temperature,
				num_ctx: config.options?.num_ctx,
				num_predict: maxPredict(),
			},
			...({ think: false } as any),
		}) as any);
		const result = res.message.content;
		console.log(`[ModelManager] chat(${role}) response length: ${result.length} chars`);
		return result;
	}

	// Cloud providers via LangChain
	const llm = createLangChainModel(role, { temperature: options?.temperature, format: options?.format });
	const outputParser = new StringOutputParser();
	const langchainMessages = messages.map((msg) => {
		if (msg.role === 'system') return new SystemMessage(msg.content);
		return new HumanMessage(msg.content);
	});
	const result = await llm.pipe(outputParser).invoke(langchainMessages);
	console.log(`[ModelManager] chat(${role}) response length: ${result.length} chars`);
	return result;
}

export { nativeClient as client };
