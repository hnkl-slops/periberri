import { execSync } from 'node:child_process';

const COMMANDS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'LC_CTYPE=UTF-8 pbcopy',
  win32: 'powershell -NoProfile -Command "[Console]::InputEncoding = [Text.Encoding]::UTF8; Set-Clipboard ([Console]::In.ReadToEnd())"',
  linux: 'wl-copy || xclip -selection clipboard',
};

/** Puts `text` on the clipboard with a command of the system. Returns whether it worked. */
export function copyText(text: string): boolean {
  const command = COMMANDS[process.platform];
  if (command === undefined) return false;
  try {
    execSync(command, { input: text, stdio: ['pipe', 'ignore', 'ignore'] });
    return true;
  } catch {
    return false;
  }
}
