import { pasteText } from "./keyboard";

export class TextInjector {
  async inject(text: string): Promise<void> {
    await pasteText(text);
  }
}