export interface ServerConfig {
  id: number;
  name: string;
  host: string;
  port: number;
  user: string;
  password: string;
  secure: boolean;
  is_default?: boolean;
  smtp_host?: string;
  smtp_port?: number;
  smtp_user?: string;
  smtp_password?: string;
  smtp_secure?: boolean;
  mailboxes?: string[];
}
