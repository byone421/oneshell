export interface ClipboardGateway {
  readText(): Promise<string>;
  writeText(text: string): Promise<void>;
}
