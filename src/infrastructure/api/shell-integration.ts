// This command is submitted only after the user chooses to start an integrated
// shell at an idle prompt. The parent shell, SSH channel and PTY stay alive.
export function shellIntegrationCommand(token: string): string {
  if (!/^[a-zA-Z0-9-]+$/u.test(token)) throw new Error('Shell integration token is invalid');
  const bash = `source ~/.bashrc
HISTFILE=/dev/null
HISTCONTROL=
HISTIGNORE=
set -o history
__oneshell_start() {
  local entry command
  entry=$(HISTTIMEFORMAT= builtin history 1)
  if [[ $entry =~ ^[[:space:]]*[0-9]+[[:space:]]+(.*)$ ]]; then command=\${BASH_REMATCH[1]}; else command=$entry; fi
  printf '\\033]6973;${token};start;'
  printf '%s' "$command" | od -An -v -tx1 | tr -d ' \n'
  printf '\\007'
}
__oneshell_prompt() {
  local result=$?
  printf '\\033]6973;${token};end;%s\\007' "$result"
  return "$result"
}
PROMPT_COMMAND=(__oneshell_prompt "\${PROMPT_COMMAND[@]-}")
PS0='\$(__oneshell_start)'"\${PS0-}"
printf '\\033]6973;${token};ready;bash\\007'
`;
  const zsh = `if [[ -f "$__ONESHELL_ORIGINAL_ZDOTDIR/.zshrc" ]]; then source "$__ONESHELL_ORIGINAL_ZDOTDIR/.zshrc"; fi
ZDOTDIR=$__ONESHELL_ORIGINAL_ZDOTDIR
unset __ONESHELL_ORIGINAL_ZDOTDIR
__oneshell_preexec() {
  printf '\\033]6973;${token};start;'
  printf '%s' "$1" | od -An -v -tx1 | tr -d ' \n'
  printf '\\007'
}
__oneshell_precmd() {
  local result=$?
  printf '\\033]6973;${token};end;%s\\007' "$result"
  return "$result"
}
preexec_functions=(__oneshell_preexec \${preexec_functions[@]-})
precmd_functions=(__oneshell_precmd \${precmd_functions[@]-})
printf '\\033]6973;${token};ready;zsh\\007'
`;
  // The entire setup is one parsed command, including both shell-specific rc
  // files. No persistent dotfiles are edited, and a private temporary directory
  // is removed when the integrated child shell exits.
  const script = `__oneshell_launch() {
  local directory result
  directory=$(mktemp -d "\${TMPDIR:-/tmp}/oneshell.XXXXXXXX") || return
  chmod 700 "$directory"
  if [ -n "\${BASH_VERSION-}" ] && [ "\${BASH_VERSINFO[0]}" -ge 4 ] && { [ "\${BASH_VERSINFO[0]}" -gt 4 ] || [ "\${BASH_VERSINFO[1]}" -ge 4 ]; }; then
    printf '%s' ${quote(bash)} > "$directory/bashrc"
    bash --noprofile --rcfile "$directory/bashrc" -i
    result=$?
  elif [ -n "\${ZSH_VERSION-}" ]; then
    printf '%s' ${quote(zsh)} > "$directory/.zshrc"
    __ONESHELL_ORIGINAL_ZDOTDIR="\${ZDOTDIR:-$HOME}" ZDOTDIR="$directory" zsh -i
    result=$?
  else
    printf '\\033]6973;${token};unsupported;shell\\007'
    result=1
  fi
  rm -f "$directory/bashrc" "$directory/.zshrc"
  rmdir "$directory"
  printf '\\033]6973;${token};disabled;%s\\007' "$result"
}
__oneshell_launch || :
unset -f __oneshell_launch`;
  return ` eval ${quote(script)}`;
}

function quote(value: string): string {
  return `'${value.replace(/'/gu, `'"'"'`)}'`;
}
