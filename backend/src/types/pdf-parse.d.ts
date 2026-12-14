declare module "pdf-parse" {
  export class PDFParse {
    constructor(options: { data: Buffer; [key: string]: any });
    getText(): Promise<{ text: string; pages: number; [key: string]: any }>;
    getSuggestions?(): Promise<any>;
    destroy(): void;
  }
}
