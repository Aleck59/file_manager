// Автообновление приложения из интерфейса (только для администраторов).
// Использует execFile с фиксированными аргументами (без shell) для защиты от инъекций.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { config } from './config.js';
import { version } from './version.js';

const execFileAsync = promisify(execFile);
const BRANCH = 'main';
const GIT_TIMEOUT = 30_000;
const NPM_TIMEOUT = 180_000;

let busy = false;

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

function ensureGitRepo() {
  if (!fs.existsSync(path.join(config.root, '.git'))) {
    throw fail(400, 'Папка приложения не является git-репозиторием — автообновление недоступно');
  }
}

async function runGit(args, timeout = GIT_TIMEOUT) {
  try {
    const { stdout } = await execFileAsync('git', ['-c', `safe.directory=${config.root}`, ...args], {
      cwd: config.root,
      timeout,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    return stdout.trim();
  } catch (err) {
    const detail = (err.stderr || err.message || '').trim().split('\n')[0];
    throw fail(502, `Ошибка git: ${detail || 'не удалось выполнить команду'}`);
  }
}

async function runNpmCi() {
  const isWin = process.platform === 'win32';
  const cmd = isWin ? 'npm.cmd' : 'npm';
  try {
    await execFileAsync(cmd, ['ci', '--omit=dev', '--no-audit', '--no-fund'], {
      cwd: config.root,
      timeout: NPM_TIMEOUT,
      maxBuffer: 2 * 1024 * 1024,
      shell: isWin,
    });
  } catch (err) {
    const detail = (err.stderr || err.message || '').trim().split('\n').slice(-2).join(' ');
    throw fail(502, `Не удалось установить зависимости (npm ci): ${detail || 'ошибка'}`);
  }
}

function parseCommits(raw) {
  if (!raw) return [];
  return raw.split('\n').filter(Boolean).map((line) => {
    const [sha, ...rest] = line.split('\t');
    return { sha, subject: rest.join('\t') };
  });
}

/** Проверяет наличие новых коммитов в origin/main. */
export async function checkUpdate() {
  ensureGitRepo();
  await runGit(['fetch', '--prune', 'origin', BRANCH]);
  const [branch, headFull, remoteFull, dirtyOut, behindRaw, logRaw] = await Promise.all([
    runGit(['rev-parse', '--abbrev-ref', 'HEAD']),
    runGit(['rev-parse', 'HEAD']),
    runGit(['rev-parse', `origin/${BRANCH}`]),
    runGit(['status', '--porcelain', '--untracked-files=no']),
    runGit(['rev-list', '--count', `HEAD..origin/${BRANCH}`]),
    runGit(['log', '--no-merges', '--format=%h\t%s', '-n', '20', `HEAD..origin/${BRANCH}`]),
  ]);
  const behind = Number(behindRaw) || 0;
  return {
    version: version.version,
    branch,
    targetBranch: BRANCH,
    currentSha: headFull.slice(0, 7),
    remoteSha: remoteFull.slice(0, 7),
    behind,
    upToDate: headFull === remoteFull,
    dirty: Boolean(dirtyOut),
    commits: parseCommits(logRaw),
  };
}

/**
 * Скачивает и применяет fast-forward обновление с origin/main,
 * при изменении package-lock.json обновляет зависимости.
 */
export async function applyUpdate() {
  ensureGitRepo();
  if (busy) throw fail(409, 'Обновление уже выполняется');
  busy = true;
  try {
    const dirty = await runGit(['status', '--porcelain', '--untracked-files=no']);
    if (dirty) {
      throw fail(409, 'На сервере есть незакоммиченные изменения файлов проекта — обновите вручную через git');
    }
    const before = await runGit(['rev-parse', 'HEAD']);
    const current = await runGit(['rev-parse', '--abbrev-ref', 'HEAD']);
    await runGit(['fetch', '--prune', 'origin', BRANCH]);

    if (current !== BRANCH) {
      try {
        await runGit(['checkout', BRANCH]);
      } catch {
        await runGit(['checkout', '-b', BRANCH, '--track', `origin/${BRANCH}`]);
      }
    }

    try {
      await runGit(['merge', '--ff-only', `origin/${BRANCH}`]);
    } catch {
      throw fail(409, `Ветка ${BRANCH} на сервере разошлась с GitHub — нужна ручная проверка (git status)`);
    }

    const after = await runGit(['rev-parse', 'HEAD']);
    const updated = before !== after;
    let depsInstalled = false;
    let commits = [];

    if (updated) {
      const logRaw = await runGit(['log', '--no-merges', '--format=%h\t%s', '-n', '20', `${before}..${after}`]);
      commits = parseCommits(logRaw);
      const changedLock = await runGit(['diff', '--name-only', before, after, '--', 'package-lock.json']);
      if (changedLock || !fs.existsSync(path.join(config.root, 'node_modules'))) {
        await runNpmCi();
        depsInstalled = true;
      }
    }

    return {
      ok: true,
      updated,
      before: before.slice(0, 7),
      after: after.slice(0, 7),
      depsInstalled,
      commits,
    };
  } finally {
    busy = false;
  }
}
