/** Describes a tool call so that the user can decide about it on the phone. */

const MAX_LENGTH = 20_000;

/** Makes characters visible that could hide or reorder parts of a command. */
const revealHidden = (text: string) =>
  text.replace(
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

const prefixLines = (prefix: string, text: unknown) =>
  String(text).split('\n').map((line) => `${prefix} ${line}`).join('\n');

export function describeApproval(tool: string, input: Record<string, unknown>): string {
  let detail: string;
  if ((tool === 'Bash' || tool === 'PowerShell') && typeof input.command === 'string') detail = input.command;
  else if (tool === 'Edit') {
    detail = `${input.file_path}\n\n${prefixLines('-', input.old_string)}\n${prefixLines('+', input.new_string)}`;
    if (input.replace_all) detail += '\n\n(every occurrence)';
  } else if (tool === 'Write') detail = `${input.file_path}\n\n${input.content}`;
  else detail = JSON.stringify(input, null, 2);
  detail = revealHidden(detail);
  if (detail.length <= MAX_LENGTH) return detail;
  // Say so first: a note at the end is easy to miss.
  return `WARNING: too long to show. ${detail.length - MAX_LENGTH} characters are cut off at the end.\n\n${detail.slice(0, MAX_LENGTH)}`;
}
