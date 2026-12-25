// Interactive prompts. Account discovery accepts only an explicitly supplied
// email and never reads AGY files, tokens, keychains, or settings.
import readline from 'node:readline';
import { hashEmailSha256, maskEmailHint } from '../../core/src/account.mjs';

export async function discoverLocalAccountCandidates({ officialEmail = '' } = {}) {
  const email = String(officialEmail || '').trim().toLowerCase();
  if (!email) return [];
  return [{ email, emailHash: hashEmailSha256(email), maskedEmail: maskEmailHint(email), sources: ['explicit'], isActive: true, sourceLabel: '显式邮箱' }];
}

export function isValidEmailInput(raw) {
  const s = String(raw || '').trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

/**
 * Interactive arrow-key selector using only Node built-ins (↑/↓, j/k, 1-9, Enter, Esc/Ctrl+C).
 * Falls back cleanly to numbered line input when stdin/stdout is not a raw-capable TTY.
 */
export async function selectMenu({
  title,
  items = [],
  defaultIndex = 0,
  stdin = process.stdin,
  stdout = process.stdout,
  allowDirectEmail = false,
} = {}) {
  if (!Array.isArray(items) || items.length === 0) return null;
  let index = Math.max(0, Math.min(items.length - 1, Number(defaultIndex) || 0));

  const useRaw = Boolean(stdin?.isTTY && stdout?.isTTY && typeof stdin.setRawMode === 'function');
  if (!useRaw) {
    stdout.write(`\n${title}\n`);
    items.forEach((item, i) => {
      const hint = item.hint ? `  (${item.hint})` : '';
      stdout.write(`  [${i + 1}] ${item.label}${hint}\n`);
    });
    const rl = readline.createInterface({ input: stdin, output: stdout });
    try {
      const promptHint = allowDirectEmail
        ? `请选择 [1-${items.length}，默认 ${index + 1}，或直接输入邮箱]: `
        : `请选择 [1-${items.length}，默认 ${index + 1}]: `;
      const answer = await new Promise((resolve) => {
        let done = false;
        rl.once('close', () => {
          if (!done) {
            done = true;
            resolve(null);
          }
        });
        rl.question(promptHint, (val) => {
          if (!done) {
            done = true;
            resolve(val);
          }
        });
      });
      if (answer === null) return null;
      const trimmed = String(answer || '').trim();
      if (!trimmed) return items[index];
      if (allowDirectEmail && isValidEmailInput(trimmed)) {
        return { value: trimmed.toLowerCase(), label: trimmed.toLowerCase(), directEmail: true };
      }
      const num = parseInt(trimmed, 10);
      if (Number.isInteger(num) && num >= 1 && num <= items.length) {
        return items[num - 1];
      }
      return items[index];
    } finally {
      rl.close();
    }
  }

  return new Promise((resolve) => {
    const ansi = {
      cyan: '\x1b[36m',
      bold: '\x1b[1m',
      dim: '\x1b[2m',
      green: '\x1b[32m',
      reset: '\x1b[0m',
      hideCursor: '\x1b[?25l',
      showCursor: '\x1b[?25h',
    };
    let renderedLines = 0;
    let settled = false;

    const render = (finalItem = null) => {
      if (renderedLines > 0) {
        stdout.write(`\x1b[${renderedLines}A\x1b[J`);
      }
      if (finalItem) {
        stdout.write(`${ansi.green}✔${ansi.reset} ${ansi.bold}${title}${ansi.reset} ${ansi.dim}›${ansi.reset} ${finalItem.label}\n`);
        renderedLines = 1;
        return;
      }
      const lines = [
        `${ansi.bold}${title}${ansi.reset} ${ansi.dim}(↑/↓ 移动，Enter 确认)${ansi.reset}`,
        ...items.map((item, i) => {
          const active = i === index;
          const pointer = active ? `${ansi.cyan}❯${ansi.reset}` : ' ';
          const lbl = active ? `${ansi.cyan}${ansi.bold}${item.label}${ansi.reset}` : item.label;
          const hint = item.hint ? `  ${ansi.dim}${item.hint}${ansi.reset}` : '';
          return `  ${pointer} ${lbl}${hint}`;
        }),
      ];
      stdout.write(`${lines.join('\n')}\n`);
      renderedLines = lines.length;
    };

    const cleanup = () => {
      stdin.removeListener('keypress', onKeypress);
      try {
        stdin.setRawMode(false);
      } catch {
        // Ignore raw mode restore errors.
      }
      stdin.pause();
      stdout.write(ansi.showCursor);
    };

    const finish = (choice) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (choice) {
        render(choice);
      } else if (renderedLines > 0) {
        stdout.write(`\x1b[${renderedLines}A\x1b[J`);
      }
      resolve(choice);
    };

    const onKeypress = (str, key = {}) => {
      if (key.ctrl && key.name === 'c') {
        finish(null);
        return;
      }
      if (key.name === 'escape') {
        finish(null);
        return;
      }
      if (key.name === 'up' || str === 'k') {
        index = (index - 1 + items.length) % items.length;
        render();
        return;
      }
      if (key.name === 'down' || str === 'j') {
        index = (index + 1) % items.length;
        render();
        return;
      }
      if (key.name === 'home') {
        index = 0;
        render();
        return;
      }
      if (key.name === 'end') {
        index = items.length - 1;
        render();
        return;
      }
      if (str && /^[1-9]$/.test(str)) {
        const idx = Number(str) - 1;
        if (idx < items.length) {
          index = idx;
          render();
        }
        return;
      }
      if (key.name === 'return' || key.name === 'enter') {
        finish(items[index]);
      }
    };

    readline.emitKeypressEvents(stdin);
    stdout.write(ansi.hideCursor);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('keypress', onKeypress);
    stdout.write('\n');
    render();
  });
}

export async function promptText({
  message,
  defaultValue = '',
  validate = null,
  stdin = process.stdin,
  stdout = process.stdout,
} = {}) {
  const rl = readline.createInterface({ input: stdin, output: stdout });
  try {
    while (true) {
      const defHint = defaultValue ? ` (${defaultValue})` : '';
      const raw = await new Promise((resolve) => {
        let done = false;
        rl.once('close', () => {
          if (!done) {
            done = true;
            resolve(null);
          }
        });
        rl.question(`${message}${defHint}: `, (val) => {
          if (!done) {
            done = true;
            resolve(val);
          }
        });
      });
      if (raw === null) return null;
      const trimmed = String(raw || '').trim();
      const val = trimmed || defaultValue;
      if (typeof validate === 'function') {
        const err = validate(val);
        if (err) {
          stdout.write(`  ⚠ ${err}\n`);
          continue;
        }
      }
      return val;
    }
  } finally {
    rl.close();
  }
}

/**
 * Interactive arrow-key account picker used by `deploy` and `master bind`.
 * Returns:
 *   { mode: 'account', email }
 *   { mode: 'skip' }
 *   { mode: 'cancel' }
 */
export async function pickAccountInteractive({
  title = '选择家庭组管理员账号',
  candidates = [],
  allowSkip = true,
  skipLabel = '仅部署看板，暂不把本机加入成员',
  stdin = process.stdin,
  stdout = process.stdout,
} = {}) {
  const items = [
    ...candidates.map((c) => ({
      kind: 'candidate',
      value: c.email,
      label: c.email,
      hint: c.sourceLabel,
    })),
    {
      kind: 'manual',
      value: '__manual__',
      label: '手动输入其他邮箱...',
      hint: '输入要绑定的 Google 家庭组主号邮箱',
    },
    ...(allowSkip
      ? [
          {
            kind: 'skip',
            value: '__skip__',
            label: skipLabel,
            hint: '不绑定本机账号',
          },
        ]
      : []),
  ];

  const picked = await selectMenu({
    title,
    items,
    defaultIndex: 0,
    stdin,
    stdout,
    allowDirectEmail: true,
  });
  if (!picked) return { mode: 'cancel' };
  if (picked.directEmail) return { mode: 'account', email: picked.value };
  if (picked.kind === 'skip') return { mode: 'skip' };
  if (picked.kind === 'candidate') return { mode: 'account', email: picked.value };

  const typed = await promptText({
    message: allowSkip ? '请输入家庭组主号邮箱（直接回车跳过）' : '请输入家庭组主号邮箱',
    defaultValue: '',
    validate: (v) => {
      if (!v) return allowSkip ? null : '请输入有效的邮箱地址（例如 master@gmail.com）';
      return isValidEmailInput(v) ? null : '邮箱格式不正确，请重新输入（例如 master@gmail.com）';
    },
    stdin,
    stdout,
  });
  if (!typed) return { mode: 'skip' };
  return { mode: 'account', email: normalizeEmail(typed) };
}
