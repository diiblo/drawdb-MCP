#!/bin/sh
set -eu

if [ $# -lt 1 ] || [ ! -f "$1" ]; then
  echo "Usage: $0 <commit-msg-file>" >&2
  exit 1
fi

msg_file="$1"
clean_msg="$(grep -v '^#' "$msg_file" || true)"

first_line="$(printf '%s\n' "$clean_msg" | awk 'NF { print; exit }')"

if [ -z "$first_line" ]; then
  echo "Commit message cannot be empty." >&2
  exit 1
fi

# Reject AI co-author trailers
if printf '%s\n' "$clean_msg" | grep -Eiq '^[[:space:]]*co-authored-by:.*(claude|anthropic|openai|chatgpt|codex|gpt-|gemini|antigravity|copilot|cursor|freebuff|windsurf|aidev|devin|aider|cline|junie|augment|assistant|\bagent\b|\bllm\b|noreply@anthropic\.com|noreply@openai\.com|\bbot\b|\bai\b)'; then
  echo "Commit rejected: AI Co-Authored-By trailers are not allowed." >&2
  exit 1
fi

# Reject generated-by / AI tool signatures
if printf '%s\n' "$clean_msg" | grep -Eiq '(🤖[[:space:]]*generated[[:space:]]+with|(generated|created|authored)[[:space:]]+(with|by)[[:space:]].*(claude|codex|chatgpt|openai|anthropic|antigravity|gemini|copilot|cursor|freebuff|windsurf|\bai\b))'; then
  echo "Commit rejected: AI tool attribution or 'Generated with' footers are not allowed." >&2
  exit 1
fi

# Allow standard git merge and revert subjects
if printf '%s\n' "$first_line" | grep -Eq '^(Merge |Revert ")'; then
  exit 0
fi

# Require short Conventional Commit header
if ! printf '%s\n' "$first_line" | grep -Eq '^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([a-z0-9._/-]+\))?!?: .+'; then
  echo "Commit rejected: subject must follow Conventional Commits (e.g. 'feat(core): add view schema')." >&2
  echo "Got: $first_line" >&2
  exit 1
fi
