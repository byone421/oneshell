function quote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export function renderQuickCommand(commandPath: string, args: string, argumentPath?: string) {
  return [quote(commandPath), args, argumentPath === undefined ? '' : quote(argumentPath)].filter(Boolean).join(' ');
}
