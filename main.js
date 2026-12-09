// src/main.js — Code Runner (pkg / apk auto-detect for MS Code)
import { window, workspace, commands, tasks, menus, terminalSwitch } from '@mscode/api';

const ongoingInstallations = new Map();

/** Cached: 'pkg' | 'apk' | null */
let detectedPm = undefined;

/** Languages already verified present this session (skip slow --version every run). */
const readyLangs = new Set();

/**
 * Per-language terminal policy (Code Runner defaults).
 * - backends: which terminals the lang supports
 * - preferred: first priority when nothing remembered
 *
 * Exceptions (product rules):
 *   python → proot only
 *   java   → dual, preferred native (heavy)
 *   default → dual, preferred proot
 */
const LANG_TERMINAL_POLICY = {
    python:     { backends: ['proot'], preferred: 'proot' },
    py:         { backends: ['proot'], preferred: 'proot' },
    java:       { backends: ['native', 'proot'], preferred: 'native' },
    javascript: { backends: ['proot', 'native'], preferred: 'proot' },
    js:         { backends: ['proot', 'native'], preferred: 'proot' },
    c:          { backends: ['proot', 'native'], preferred: 'proot' },
    cpp:        { backends: ['proot', 'native'], preferred: 'proot' },
    go:         { backends: ['proot', 'native'], preferred: 'proot' },
    rust:       { backends: ['proot', 'native'], preferred: 'proot' },
    ruby:       { backends: ['proot', 'native'], preferred: 'proot' },
    php:        { backends: ['proot', 'native'], preferred: 'proot' },
};

function langPolicy(langId) {
    const p = LANG_TERMINAL_POLICY[langId] || {
        backends: ['proot', 'native'],
        preferred: 'proot',
    };
    try {
        const cfg = workspace.getConfiguration('coderunner');
        // coderunner.terminalPriority.java = 'native' | 'proot'
        const userP = cfg.get?.(`terminalPriority.${langId}`)
            || cfg.get?.('terminalPriority')?.[langId];
        if (userP === 'native' || userP === 'proot') {
            if (p.backends.includes(userP)) {
                return { backends: p.backends, preferred: userP };
            }
        }
    } catch (_) {}
    return p;
}

function getRememberedBackend(langId) {
    try {
        const cfg = workspace.getConfiguration('coderunner');
        const v = cfg.get?.(`lastTerminal.${langId}`);
        if (v === 'native' || v === 'proot') return v;
    } catch (_) {}
    return null;
}

function setRememberedBackend(langId, backend) {
    try {
        const cfg = workspace.getConfiguration('coderunner');
        if (typeof cfg.update === 'function') {
            cfg.update(`lastTerminal.${langId}`, backend, true);
        }
    } catch (_) {}
}

/**
 * Resolve which terminal backend to use for this language run.
 * Uses terminalSwitch.resolveBackend when available; otherwise heuristics.
 */
async function resolveBackendForLang(langId) {
    const policy = langPolicy(langId);
    const remembered = getRememberedBackend(langId);

    if (terminalSwitch && typeof terminalSwitch.resolveBackend === 'function') {
        const r = await terminalSwitch.resolveBackend({
            backends: policy.backends,
            preferred: policy.preferred,
            remembered,
            confirm: true,
            title: 'Code Runner',
            softMessage:
                langId === 'java'
                    ? 'Java can run on both terminals (heavy JVM — native preferred).\n\n' +
                      'Switch to the preferred terminal, or stay on the current one?'
                    : undefined,
            hardMessage:
                policy.backends.length === 1
                    ? `This language only runs on ${
                        policy.backends[0] === 'proot' ? 'Linux (Alpine)' : 'Android (native)'
                      }. Switch to continue?`
                    : undefined,
        });
        if (r?.cancelled) return null;
        return r.backend || policy.preferred;
    }

    // Fallback without terminalSwitch API
    return policy.preferred;
}

/** Map backend → package manager used for install/check commands. */
function pmForBackend(backend) {
    return backend === 'native' ? 'pkg' : 'apk';
}


/**
 * Resolve javac/java under $PREFIX.
 *
 * Termux openjdk-17 extracts to $PREFIX/lib/jvm/java-17-openjdk/ — often WITHOUT
 * $PREFIX/bin/javac symlinks (confirmed on MS Code device). Android also blocks
 * direct exec of app-private ELFs → run via $MSCODE_LINKER when needed.
 */
/**
 * Locate javac/java on Termux $PREFIX or Alpine /usr (proot).
 */
function javaResolveShell() {
    return (
        'resolve_java() { ' +
        '  JAVAC=""; JAVA=""; ' +
        '  for c in ' +
        '    "$PREFIX/bin/javac" /usr/bin/javac /usr/lib/jvm/default-jvm/bin/javac ' +
        '    /usr/lib/jvm/java-17-openjdk/bin/javac /usr/lib/jvm/java-21-openjdk/bin/javac ' +
        '    "$PREFIX/opt/openjdk/bin/javac"; do ' +
        '    [ -n "$c" ] && [ -f "$c" ] && JAVAC="$c" && break; ' +
        '  done; ' +
        '  if [ -z "$JAVAC" ]; then ' +
        '    for d in "$PREFIX/lib/jvm" /usr/lib/jvm; do ' +
        '      [ -d "$d" ] || continue; ' +
        '      JAVAC=$(find "$d" -type f -name javac 2>/dev/null | head -1); ' +
        '      [ -n "$JAVAC" ] && break; ' +
        '    done; ' +
        '  fi; ' +
        '  if [ -n "$JAVAC" ]; then ' +
        '    JAVA="$(dirname "$JAVAC")/java"; ' +
        '    [ -f "$JAVA" ] || JAVA=$(find "$(dirname "$JAVAC")/.." -type f -name java 2>/dev/null | head -1); ' +
        '  fi; ' +
        '  if [ -z "$JAVA" ]; then ' +
        '    for c in "$PREFIX/bin/java" /usr/bin/java; do [ -f "$c" ] && JAVA="$c" && break; done; ' +
        '  fi; ' +
        '}; '
    );
}

function javaRunCmd(ctx) {
    // Alpine/proot: /usr/* runs directly. Native $PREFIX needs elf/linker.
    return (
        javaResolveShell() +
        'resolve_java; ' +
        'if [ -z "$JAVAC" ] || [ ! -f "$JAVAC" ]; then ' +
        '  echo "[Error] javac not found (install openjdk17-jdk or openjdk-17)."; ' +
        '  echo "[Hint] ls /usr/lib/jvm $PREFIX/lib/jvm 2>/dev/null"; ' +
        '  exit 127; ' +
        'fi; ' +
        'echo "[Java] javac=$JAVAC"; ' +
        'echo "[Java] java=$JAVA"; ' +
        'run_tool() { ' +
        '  _t="$1"; shift; ' +
        '  case "$_t" in /usr/*) "$_t" "$@"; return $?; esac; ' +
        '  if command -v elf >/dev/null 2>&1; then elf "$_t" "$@"; return $?; fi; ' +
        '  _L="${MSCODE_LINKER:-}"; ' +
        '  if [ -z "$_L" ] || [ ! -x "$_L" ]; then ' +
        '    _L=/system/bin/linker64; [ -x "$_L" ] || _L=/system/bin/linker; ' +
        '  fi; ' +
        '  if [ -x "$_L" ]; then "$_L" "$_t" "$@"; else "$_t" "$@"; fi; ' +
        '}; ' +
        `cd "${ctx.dir}" && ` +
        `run_tool "$JAVAC" "${ctx.fileName}" && run_tool "$JAVA" -cp . "${ctx.fileNameNoExt}"`
    );
}

function javaCheckCmd() {
    return (
        javaResolveShell() +
        'resolve_java; [ -n "$JAVAC" ] && [ -f "$JAVAC" ] && [ -n "$JAVA" ] && [ -f "$JAVA" ]'
    );
}

/** Native Termux install. */
function javaInstallCmdPkg() {
    return (
        '(pkg install openjdk-17 || pkg install openjdk-21 || pkg install openjdk) && ' +
        javaResolveShell() +
        'resolve_java; ' +
        'if [ -n "$JAVAC" ] && [ -f "$JAVAC" ]; then ' +
        '  mkdir -p "$PREFIX/bin"; ' +
        '  ln -sf "$JAVAC" "$PREFIX/bin/javac" 2>/dev/null || true; ' +
        '  ln -sf "$JAVA" "$PREFIX/bin/java" 2>/dev/null || true; ' +
        '  echo "[Java] linked $JAVAC -> $PREFIX/bin/javac"; ' +
        'else ' +
        '  echo "[Java] WARN: javac still missing after pkg install"; exit 1; ' +
        'fi'
    );
}

/** Alpine (proot) install — package is openjdk17-jdk, not openjdk-17. */
function javaInstallCmdApk() {
    return (
        'apk update; ' +
        '(apk add --no-cache openjdk17-jdk || apk add --no-cache openjdk17 || apk add --no-cache openjdk21-jdk) && ' +
        javaResolveShell() +
        'resolve_java; ' +
        'if [ -n "$JAVAC" ] && [ -f "$JAVAC" ]; then ' +
        '  echo "[Java] Alpine javac=$JAVAC java=$JAVA"; ' +
        'else ' +
        '  echo "[Java] WARN: javac missing after apk add"; ' +
        '  ls -la /usr/lib/jvm 2>/dev/null; exit 1; ' +
        'fi'
    );
}

/**
 * Detect package manager once.
 * Termux-style native bootstrap → pkg
 * Alpine / proot rootfs → apk
 */
/**
 * Prefer Alpine (apk / proot). Native pkg only if settings force native
 * or apk is unavailable.
 */
async function preferredBackend() {
    try {
        // Extension API may expose workspace.getConfiguration
        const cfg = workspace.getConfiguration?.('terminal');
        const mode = cfg?.get?.('defaultExecMode') ?? cfg?.defaultExecMode;
        if (mode === 'native') return 'native';
    } catch (_) {}
    return 'proot';
}

async function detectPackageManager() {
    if (detectedPm !== undefined) return detectedPm;

    const backend = await preferredBackend();

    // Default: proot → apk
    if (backend === 'proot') {
        try {
            const apkCheck = await tasks.execute(
                'apk --version >/dev/null 2>&1',
                '/',
                () => {},
                false,
                'proot',
            ).result;
            if (apkCheck?.exitCode === 0) {
                detectedPm = 'apk';
                return detectedPm;
            }
        } catch (_) {}
        // Alpine not ready yet — still prefer apk install path (will set up via proot)
        detectedPm = 'apk';
        return detectedPm;
    }

    // Native path
    try {
        const pkgCheck = await tasks.execute(
            'pkg help >/dev/null 2>&1',
            '/',
            () => {},
            false,
            'native',
        ).result;
        if (pkgCheck?.exitCode === 0) {
            detectedPm = 'pkg';
            return detectedPm;
        }
    } catch (_) {}

    detectedPm = 'apk';
    return detectedPm;
}


/** Run shell on preferred backend (proot when pm=apk). */
function execTask(command, cwd, onData, backend) {
    // Explicit backend wins; else apk→proot / pkg→native from last detect
    const mode =
        backend === 'native' || backend === 'proot'
            ? backend
            : detectedPm === 'pkg'
              ? 'native'
              : 'proot';
    // tasks.execute(cmd, cwd, onData, channel|false, execType)
    return tasks.execute(
        command,
        cwd || '/',
        onData || (() => {}),
        false,
        mode,
    );
}

/**
 * Build LANG_CONFIG for the detected package manager.
 * Termux packages differ from Alpine (clang vs gcc, python vs python3, etc.)
 */
function buildLangConfig(pm) {
    if (pm === 'apk') {
        return {
            python: {
                checkCmd: 'python3 --version',
                installCmd: 'apk update && apk add --no-cache python3',
                runCmd: (ctx) => `python3 -u "${ctx.filePath}"`,
                pkgName: 'Python 3',
            },
            javascript: {
                checkCmd: 'node --version',
                installCmd: 'apk update && apk add --no-cache nodejs npm',
                runCmd: (ctx) => `node "${ctx.filePath}"`,
                pkgName: 'Node.js',
            },
            // Default = active file only (same as VS Code Code Runner).
            // Alpine proot: Android external storage (/storage/emulated/0, /sdcard)
            // is mounted noexec, so binaries must be compiled to and run from /tmp.
            c: {
                checkCmd: 'gcc --version',
                installCmd: 'apk update && apk add --no-cache build-base',
                runCmd: (ctx) =>
                    `cd "${ctx.dir}" && gcc "${ctx.fileName}" -o /tmp/a.out -I. && /tmp/a.out`,
                terminalCmd: (ctx) =>
                    `cd "${ctx.dir}" && gcc "${ctx.fileName}" -o /tmp/a.out -I. && /tmp/a.out`,
                displayCmd: (ctx) =>
                    `cd "${ctx.dir}" && gcc "${ctx.fileName}" -o /tmp/a.out -I. && /tmp/a.out`,
                pkgName: 'C Compiler (gcc)',
            },
            cpp: {
                checkCmd: 'g++ --version',
                installCmd: 'apk update && apk add --no-cache build-base',
                runCmd: (ctx) =>
                    `cd "${ctx.dir}" && g++ "${ctx.fileName}" -o /tmp/a.out -I. && /tmp/a.out`,
                terminalCmd: (ctx) =>
                    `cd "${ctx.dir}" && g++ "${ctx.fileName}" -o /tmp/a.out -I. && /tmp/a.out`,
                displayCmd: (ctx) =>
                    `cd "${ctx.dir}" && g++ "${ctx.fileName}" -o /tmp/a.out -I. && /tmp/a.out`,
                pkgName: 'C++ Compiler (g++)',
            },
            java: {
                // Runs under proot via execTask — use PATH tools first
                checkCmd:
                    'command -v javac >/dev/null 2>&1 && command -v java >/dev/null 2>&1 && javac -version 2>&1',
                installCmd: javaInstallCmdApk(),
                runCmd: javaRunCmd,
                terminalCmd: (ctx) =>
                    `cd "${ctx.dir}" && javac "${ctx.fileName}" && java -cp . "${ctx.fileNameNoExt}"`,
                displayCmd: (ctx) =>
                    `cd "${ctx.dir}" && javac "${ctx.fileName}" && java -cp . "${ctx.fileNameNoExt}"`,
                pkgName: 'Java (OpenJDK 17)',
            },
            go: {
                checkCmd: 'go version',
                installCmd: 'apk update && apk add --no-cache go',
                runCmd: (ctx) => `cd "${ctx.dir}" && go run "${ctx.fileName}"`,
                pkgName: 'Go',
            },
            rust: {
                checkCmd: 'rustc --version',
                installCmd: 'apk update && apk add --no-cache rust cargo',
                runCmd: (ctx) => `cd "${ctx.dir}" && rustc "${ctx.fileName}" -o /tmp/rust_out && /tmp/rust_out`,
                terminalCmd: (ctx) => `cd "${ctx.dir}" && rustc "${ctx.fileName}" -o /tmp/rust_out && /tmp/rust_out`,
                pkgName: 'Rust',
            },
            ruby: {
                checkCmd: 'ruby --version',
                installCmd: 'apk update && apk add --no-cache ruby',
                runCmd: (ctx) => `ruby "${ctx.filePath}"`,
                pkgName: 'Ruby',
            },
            php: {
                checkCmd: 'php --version',
                installCmd: 'apk update && apk add --no-cache php',
                runCmd: (ctx) => `php "${ctx.filePath}"`,
                pkgName: 'PHP',
            },
        };
    }

    // ── Termux-style pkg (native Bionic bootstrap) ──
    // No gcc package — use clang. python binary is `python` / `python3`.
    return {
        python: {
            checkCmd: 'python --version || python3 --version',
            installCmd: 'pkg install python',
            runCmd: (ctx) => `python -u "${ctx.filePath}" 2>/dev/null || python3 -u "${ctx.filePath}"`,
            pkgName: 'Python',
        },
        javascript: {
            checkCmd: 'node --version',
            installCmd: 'pkg install nodejs',
            runCmd: (ctx) => `node "${ctx.filePath}"`,
            pkgName: 'Node.js',
        },
        // Background jobs source mscode_env where `ls`/`mkdir` may be busybox
        // wrappers — if nativeLibraryDir path is stale those fail. Use /system/bin/*
        // and inline proot + linker (no shell functions).
        // Default = active file ONLY (matches VS Code Code Runner).
        // Modular multi-file: set executorMap, e.g.
        //   "c": "cd $dir && clang *.c -o a.out -fPIE -pie -I. && run a.out"
        // clang runs under proot (MSCODE_PROOT) because Termux NDK clang needs it
        // on Android; the produced binary is executed with the system linker.
        c: {
            checkCmd: 'test -f "$PREFIX/bin/clang"',
            installCmd: 'pkg install clang ndk-sysroot',
            runCmd: (ctx) =>
                `cd "${ctx.dir}" && ` +
                `OUT="\${TMPDIR:-\$PREFIX/tmp}/mscode_a.out" && ` +
                `/system/bin/mkdir -p "\${TMPDIR:-\$PREFIX/tmp}" && ` +
                `PR="\${MSCODE_PROOT}" && LK="\${MSCODE_LINKER:-/system/bin/linker64}" && ` +
                `if [ -z "\$PR" ] || [ ! -f "\$PR" ]; then echo "MSCODE_PROOT/libproot.so missing"; exit 127; fi && ` +
                `SRC="${ctx.fileName}" && ` +
                `echo "[compile] \$SRC → \$OUT" && ` +
                `"\$PR" --link2symlink --kill-on-exit -0 -r / ` +
                `-b /system -b /data -b /dev -b /proc -b /sys -b /storage -b /sdcard ` +
                `-b "\${TMPDIR:-\$PREFIX/tmp}:/data/data/com.termux/files/usr/tmp" ` +
                `-b "\${TMPDIR:-\$PREFIX/tmp}:/tmp" -w "\$PWD" ` +
                `"\$PREFIX/bin/clang" -fPIE -pie -I. "\$SRC" -o "\$OUT" && ` +
                `CP="\${TMPDIR:-\$PREFIX/tmp}/mscode_run_\$\$" && ` +
                `/system/bin/cp "\$OUT" "\$CP" && ` +
                `(/system/bin/chmod 755 "\$CP" 2>/dev/null || true) && ` +
                `"\$LK" "\$CP"; ST=\$?; /system/bin/rm -f "\$CP"; exit \$ST`,
            terminalCmd: (ctx) =>
                `cd "${ctx.dir}" && clang "${ctx.fileName}" -o a.out -fPIE -pie -I. && run a.out`,
            displayCmd: (ctx) =>
                `cd "${ctx.dir}" && clang "${ctx.fileName}" -o a.out -fPIE -pie -I. && run a.out`,
            pkgName: 'C Compiler (clang)',
        },
        cpp: {
            checkCmd: 'test -f "$PREFIX/bin/clang++"',
            installCmd: 'pkg install clang ndk-sysroot',
            runCmd: (ctx) =>
                `cd "${ctx.dir}" && ` +
                `OUT="\${TMPDIR:-\$PREFIX/tmp}/mscode_a.out" && ` +
                `/system/bin/mkdir -p "\${TMPDIR:-\$PREFIX/tmp}" && ` +
                `PR="\${MSCODE_PROOT}" && LK="\${MSCODE_LINKER:-/system/bin/linker64}" && ` +
                `if [ -z "\$PR" ] || [ ! -f "\$PR" ]; then echo "MSCODE_PROOT/libproot.so missing"; exit 127; fi && ` +
                `SRC="${ctx.fileName}" && ` +
                `echo "[compile] \$SRC → \$OUT" && ` +
                `"\$PR" --link2symlink --kill-on-exit -0 -r / ` +
                `-b /system -b /data -b /dev -b /proc -b /sys -b /storage -b /sdcard ` +
                `-b "\${TMPDIR:-\$PREFIX/tmp}:/data/data/com.termux/files/usr/tmp" ` +
                `-b "\${TMPDIR:-\$PREFIX/tmp}:/tmp" -w "\$PWD" ` +
                `"\$PREFIX/bin/clang++" -fPIE -pie -I. "\$SRC" -o "\$OUT" && ` +
                `CP="\${TMPDIR:-\$PREFIX/tmp}/mscode_run_\$\$" && ` +
                `/system/bin/cp "\$OUT" "\$CP" && ` +
                `(/system/bin/chmod 755 "\$CP" 2>/dev/null || true) && ` +
                `"\$LK" "\$CP"; ST=\$?; /system/bin/rm -f "\$CP"; exit \$ST`,
            terminalCmd: (ctx) =>
                `cd "${ctx.dir}" && clang++ "${ctx.fileName}" -o a.out -fPIE -pie -I. && run a.out`,
            displayCmd: (ctx) =>
                `cd "${ctx.dir}" && clang++ "${ctx.fileName}" -o a.out -fPIE -pie -I. && run a.out`,
            pkgName: 'C++ Compiler (clang++)',
        },
        java: {
            // Termux openjdk → $PREFIX/lib/jvm/java-17-openjdk/ (often no $PREFIX/bin symlinks)
            checkCmd: javaCheckCmd(),
            installCmd: javaInstallCmdPkg(),
            runCmd: javaRunCmd,
            terminalCmd: (ctx) =>
                `cd "${ctx.dir}" && javac "${ctx.fileName}" && java -cp . "${ctx.fileNameNoExt}"`,
            displayCmd: (ctx) =>
                `cd "${ctx.dir}" && javac "${ctx.fileName}" && java -cp . "${ctx.fileNameNoExt}"`,
            pkgName: 'Java (OpenJDK)',
        },
        go: {
            checkCmd: 'go version',
            installCmd: 'pkg install golang',
            runCmd: (ctx) => `cd "${ctx.dir}" && go run "${ctx.fileName}"`,
            pkgName: 'Go',
        },
        rust: {
            checkCmd: 'rustc --version',
            installCmd: 'pkg install rust',
            runCmd: (ctx) => `cd "${ctx.dir}" && rustc "${ctx.fileName}" -o "$TMPDIR/rust_out" && "$TMPDIR/rust_out"`,
            terminalCmd: (ctx) => `cd "${ctx.dir}" && rustc "${ctx.fileName}" -o "\${TMPDIR:-\$PREFIX/tmp}/rust_out" && run "\${TMPDIR:-\$PREFIX/tmp}/rust_out"`,
            pkgName: 'Rust',
        },
        ruby: {
            checkCmd: 'ruby --version',
            installCmd: 'pkg install ruby',
            runCmd: (ctx) => `ruby "${ctx.filePath}"`,
            pkgName: 'Ruby',
        },
        php: {
            checkCmd: 'php --version',
            installCmd: 'pkg install php',
            runCmd: (ctx) => `php "${ctx.filePath}"`,
            pkgName: 'PHP',
        },
    };
}

export function activate(context) {
    console.log('[Code Runner] Successfully Activated! (default: Alpine/proot)');
    detectedPm = undefined; // re-detect with proot preference

    const channels = {};

    function getOutputChannel(langId) {
        const channelName = `Code Runner: ${langId.toUpperCase()}`;
        if (!channels[channelName]) {
            const newChannel = window.createOutputChannel(channelName);
            channels[channelName] = newChannel;
            context.subscriptions.push(newChannel);
        }
        return channels[channelName];
    }

    async function getLangConfig(langId, backend) {
        // Prefer explicit backend → pm mapping (dual terminal)
        let pm;
        if (backend === 'native' || backend === 'proot') {
            pm = pmForBackend(backend);
            detectedPm = pm;
        } else {
            pm = await detectPackageManager();
        }
        const base = buildLangConfig(pm);
        base.py = base.python;
        base.js = base.javascript;
        base.rs = base.rust;
        base.rb = base.ruby;
        return base[langId] || null;
    }

    /** Apply user executorMap template placeholders (VS Code Code Runner compatible). */
    function applyExecutorTemplate(template, ctx) {
        const dirNoSlash = ctx.dir.replace(/\/+$/, '');
        return String(template)
            .replace(/\$workspaceRoot/g, ctx.workspaceRoot || ctx.dir)
            .replace(/\$dirWithoutTrailingSlash/g, dirNoSlash)
            .replace(/\$dir/g, ctx.dir)
            .replace(/\$fileNameWithoutExt/g, ctx.fileNameNoExt)
            .replace(/\$fileName/g, ctx.fileName)
            .replace(/\$fullFileName/g, ctx.filePath)
            .replace(/\$file/g, ctx.filePath);
    }

    /**
     * Resolve the real shell command + short display label.
     * Priority: extension map → language map → built-in runCmd.
     */
    function resolveRunCommand(langId, config, ctx, settings) {
        const byExt = settings.get('executorMapByFileExtension', {}) || {};
        const byLang = settings.get('executorMap', {}) || {};
        // Guard: settings UI sometimes returns non-objects
        const extMap = byExt && typeof byExt === 'object' && !Array.isArray(byExt) ? byExt : {};
        const langMap = byLang && typeof byLang === 'object' && !Array.isArray(byLang) ? byLang : {};
        const ext = ctx.fileName.includes('.')
            ? '.' + ctx.fileName.split('.').pop()
            : '';
        const alias =
            langId === 'py' ? 'python' : langId === 'js' ? 'javascript' : langId === 'rs' ? 'rust' : langId;
        const customRaw =
            (ext && extMap[ext]) ||
            langMap[langId] ||
            langMap[alias] ||
            null;
        const custom = customRaw != null ? String(customRaw).trim() : '';

        // Always build the real built-in command for execution fallback / display base
        const builtinCmd = typeof config.runCmd === 'function' ? config.runCmd(ctx) : '';
        const builtinShown =
            (typeof config.displayCmd === 'function' && config.displayCmd(ctx)) ||
            (builtinCmd.length > 100
                ? builtinCmd.slice(0, 90).replace(/\s+/g, ' ') + '…'
                : builtinCmd);

        if (custom) {
            // User override — execute exactly what they set (shown = same)
            const cmd = applyExecutorTemplate(custom, ctx);
            return { cmd, shown: cmd, isCustom: true };
        }

        // Built-in: full runCmd executes; short displayCmd is UI-only
        return { cmd: builtinCmd, shown: builtinShown, isCustom: false };
    }

    /** Filter streaming output: hide [compile] lines unless enabled. */
    function makeOutputFilter(showCompile) {
        let buf = '';
        return (chunk, append) => {
            if (showCompile) {
                append(chunk);
                return;
            }
            buf += chunk;
            const parts = buf.split('\n');
            buf = parts.pop() ?? '';
            for (const line of parts) {
                if (/^\s*\[compile\]/i.test(line)) continue;
                append(line + '\n');
            }
        };
    }

    function sleep(ms) {
        return new Promise((r) => setTimeout(r, ms));
    }

    /**
     * Run-in-terminal with reuse. Host must implement sendText reliably;
     * we force show, add newline, and optionally recreate the session.
     */
    async function runInIntegratedTerminal(cmd, settings, backend) {
        const termName = settings.get('terminalName', 'Code Runner') || 'Code Runner';
        const reuse = settings.get('terminalReuse', true);
        const clearPrev = settings.get('clearPreviousOutput', true);
        const targetBackend =
            backend === 'native' || backend === 'proot'
                ? backend
                : (await preferredBackend()) || (detectedPm === 'pkg' ? 'native' : 'proot');

        let terminal = null;
        try {
            const list = window.terminals || [];
            terminal = list.find((t) => t && (t.name === termName || t.title === termName));
        } catch (_) {}

        const backendMismatch =
            terminal &&
            terminal.execType &&
            targetBackend &&
            terminal.execType !== targetBackend;

        if (!reuse || !terminal || backendMismatch) {
            try {
                if (terminal && typeof terminal.dispose === 'function') terminal.dispose();
            } catch (_) {}
            terminal = window.createTerminal({ name: termName, execType: targetBackend });
            // Give host time to attach PTY / xterm
            await sleep(150);
        }

        if (!terminal) {
            window.showErrorMessage('Could not open Code Runner terminal.');
            return;
        }

        try {
            if (typeof terminal.show === 'function') terminal.show(true);
        } catch (_) {
            try {
                terminal.show();
            } catch (__) {}
        }

        // Second run on same session: ensure shell is ready to accept input
        await sleep(50);

        const payload = clearPrev ? `clear\n${cmd}` : cmd;
        try {
            // VS Code style: sendText(text, addNewLine?)
            if (terminal.sendText.length >= 2) {
                terminal.sendText(payload, true);
            } else {
                // Ensure trailing newline so the shell executes
                const text = payload.endsWith('\n') ? payload : payload + '\n';
                terminal.sendText(text);
            }
        } catch (e) {
            console.error('[Code Runner] sendText failed', e);
            // Last resort: new terminal
            try {
                const t2 = window.createTerminal({ name: termName, execType: targetBackend });
                await sleep(150);
                t2.show(true);
                t2.sendText(payload.endsWith('\n') ? payload : payload + '\n');
            } catch (e2) {
                window.showErrorMessage('Terminal send failed: ' + (e2?.message || e2));
            }
        }
    }

    async function ensureEnvironment(langId) {
        if (ongoingInstallations.has(langId)) {
            console.log(`[Code Runner] Setup for ${langId} already in progress…`);
            return ongoingInstallations.get(langId);
        }

        const setupPromise = (async () => {
            try {
                // Resolve terminal first so check/install run on the right backend
                const backend = await resolveBackendForLang(langId);
                if (!backend) {
                    window.showInformationMessage?.('Code Runner cancelled.');
                    return false;
                }
                const config = await getLangConfig(langId, backend);
                if (!config) return false;

                const readyKey = `${langId}:${backend}`;
                if (readyLangs.has(readyKey) || readyLangs.has(langId)) return true;

                const checkTask = execTask(config.checkCmd, '/', () => {}, backend);
                const checkResult = await checkTask.result;
                if (checkResult && checkResult.exitCode === 0) {
                    readyLangs.add(readyKey);
                    readyLangs.add(langId);
                    setRememberedBackend(langId, backend);
                    return true;
                }

                const pm = pmForBackend(backend);
                detectedPm = pm;
                const setupOut = getOutputChannel('SETUP');
                setupOut.show();
                setupOut.clear();
                setupOut.appendLine(`[System] ${config.pkgName} missing.`);
                setupOut.appendLine(`[Terminal] ${backend}  [PM] ${pm}`);
                setupOut.appendLine(`[Running] ${config.installCmd}\n`);

                const progress = window.withProgress(
                    `Setting up ${config.pkgName}…`,
                    `Check "Code Runner: SETUP" output for details.`,
                );

                const installTask = execTask(config.installCmd, '/', (data) => {
                    setupOut.append(data);
                }, backend);

                setupOut.onDidKill(() => {
                    installTask.kill();
                    setupOut.appendLine(`\n[Killed] Setup cancelled by user.`);
                });

                const installResult = await installTask.result;
                setupOut.clearKillHandler();

                if (installResult && installResult.exitCode === 0) {
                    // Re-verify binary is actually reachable (pkg can exit 0 while
                    // PATH / $PREFIX/bin still missing the tool — Java hit this).
                    const recheck = await execTask(config.checkCmd, '/', () => {}, backend).result;
                    if (recheck && recheck.exitCode === 0) {
                        progress.done(`${config.pkgName} installed!`);
                        setupOut.appendLine(`\n[Done] ${config.pkgName} setup completed.`);
                        readyLangs.add(`${langId}:${backend}`);
                        readyLangs.add(langId);
                        setRememberedBackend(langId, backend);
                        return true;
                    }
                    progress.error('Installed but not found on PATH');
                    setupOut.appendLine(
                        `\n[Error] Package installed but check failed: ${config.checkCmd}`,
                    );
                    setupOut.appendLine(
                        `[Hint] For Java try: ls -la "$PREFIX/bin/javac" "$PREFIX/lib/jvm"`,
                    );
                    return false;
                }

                progress.error('Setup Failed');
                setupOut.appendLine(
                    `\n[Error] Installation failed (exit ${installResult ? installResult.exitCode : 'unknown'}).`,
                );
                window.showErrorMessage(`Failed to install ${config.pkgName}. Check Output panel.`);
                return false;
            } catch (err) {
                console.error('[Code Runner] Environment setup error:', err);
                return false;
            } finally {
                ongoingInstallations.delete(langId);
            }
        })();

        ongoingInstallations.set(langId, setupPromise);
        return setupPromise;
    }

    const DEFAULTS = {
        clearPreviousOutput: true,
        saveFileBeforeRun: true,
        runInTerminal: false,
        terminalReuse: true,
        showRunningMessage: true,
        showCompileMessage: false,
        showDoneMessage: true,
        ignoreSelection: true,
        preserveFocus: true,
        executorMap: {},
        executorMapByFileExtension: {},
        defaultLanguage: '',
        cwd: '',
        terminalName: 'Code Runner',
        // Per-language first-priority terminal (user can change in settings)
        terminalPriority: {
            python: 'proot',
            java: 'native',
            javascript: 'proot',
            c: 'proot',
            cpp: 'proot',
            go: 'proot',
            rust: 'proot',
            ruby: 'proot',
            php: 'proot',
        },
        lastTerminal: {},
    };

    const executeCode = async () => {
        const editor = window.activeTextEditor;
        if (!editor) return window.showErrorMessage('No active file to run.');

        const fileUri = editor.document.uri;
        let langId = editor.document.languageId.toLowerCase();
        const filePath = decodeURIComponent(fileUri.replace('file://', ''));

        const pathParts = filePath.split('/');
        const fileName = pathParts.pop();
        let dir = pathParts.join('/');
        const fileNameNoExt = fileName.split('.').slice(0, -1).join('.') || fileName;

        const settings = workspace.getConfiguration('coderunner');
        const forcedLang = (settings.get('defaultLanguage', '') || '').trim().toLowerCase();
        if (forcedLang) langId = forcedLang;

        const customCwd = (settings.get('cwd', '') || '').trim();
        if (customCwd) dir = customCwd;

        // Dual-terminal resolve BEFORE install/run (proot vs native)
        const backend = await resolveBackendForLang(langId);
        if (!backend) {
            return window.showInformationMessage?.('Code Runner cancelled.') || undefined;
        }

        const config = await getLangConfig(langId, backend);
        if (!config) {
            return window.showErrorMessage(`Language '${langId}' not supported by Code Runner.`);
        }

        const clearPrev = settings.get('clearPreviousOutput', DEFAULTS.clearPreviousOutput);
        const runInTerminal = settings.get('runInTerminal', DEFAULTS.runInTerminal);
        const saveBeforeRun = settings.get('saveFileBeforeRun', DEFAULTS.saveFileBeforeRun);
        const showRunning = settings.get('showRunningMessage', DEFAULTS.showRunningMessage);
        const showCompile = settings.get('showCompileMessage', DEFAULTS.showCompileMessage);
        const showDone = settings.get('showDoneMessage', DEFAULTS.showDoneMessage);

        if (saveBeforeRun) {
            try {
                await commands.executeCommand('workbench.action.files.save');
            } catch (_) {}
        }

        // ensureEnvironment will resolve backend again (uses memory / same policy)
        const isReady = await ensureEnvironment(langId);
        if (!isReady) return;

        let workspaceRoot = dir;
        try {
            const folders = workspace.workspaceFolders;
            if (folders && folders.length > 0) {
                const rootUri = folders[0].uri || folders[0];
                workspaceRoot = decodeURIComponent(String(rootUri).replace(/^file:\/\//, ''));
            }
        } catch (_) {}

        const ctx = { filePath, dir, fileName, fileNameNoExt, workspaceRoot };
        const resolved = resolveRunCommand(langId, config, ctx, settings);
        let cmd = resolved.cmd;
        let shown = resolved.shown;

        // Interactive terminal: use backend-safe terminalCmd (e.g. /tmp/a.out on Alpine
        // proot so /storage/emulated/0 noexec never fails, clang+run on native).
        // Output panel / tasks.execute: MUST use full runCmd; displayCmd is label-only.
        if (runInTerminal) {
            if (!resolved.isCustom) {
                if (typeof config.terminalCmd === 'function') {
                    cmd = config.terminalCmd(ctx);
                    shown = cmd;
                } else if (typeof config.displayCmd === 'function') {
                    cmd = config.displayCmd(ctx);
                    shown = cmd;
                }
            }
            setRememberedBackend(langId, backend);
            await runInIntegratedTerminal(cmd, settings, backend);
            return;
        }

        // Safety: C/C++ output-panel must not run the short ./a.out form
        if (
            !resolved.isCustom &&
            (langId === 'c' || langId === 'cpp') &&
            typeof config.runCmd === 'function'
        ) {
            cmd = config.runCmd(ctx);
            if (typeof config.displayCmd === 'function') {
                shown = config.displayCmd(ctx);
            }
        }

        if (!cmd || !String(cmd).trim()) {
            return window.showErrorMessage('Code Runner: empty run command.');
        }

        const out = getOutputChannel(langId);
        out.show();
        if (clearPrev) out.clear();

        if (showRunning) {
            out.appendLine(`[Running] ${shown}`);
        }
        const startTime = Date.now();
        const filter = makeOutputFilter(showCompile);

        // cwd '' — cmd already contains cd; avoid sdcard as process cwd side-effects
        const task = execTask(cmd, '/', (data) => {
            filter(data, (s) => out.append(s));
        }, backend);

        // Remember choice so next run of this language skips the switch dialog
        setRememberedBackend(langId, backend);

        out.onDidKill(() => {
            task.kill();
            out.appendLine(`\n[Process Killed by User]`);
        });

        const { exitCode } = await task.result;
        out.clearKillHandler();

        // flush filter remainder
        filter('\n', (s) => out.append(s));

        if (showDone) {
            const timeTaken = ((Date.now() - startTime) / 1000).toFixed(3);
            out.appendLine(`\n[Done] exited with code=${exitCode} in ${timeTaken} seconds`);
        }
    };

    const resetSettings = async () => {
        const settings = workspace.getConfiguration('coderunner');
        for (const [key, value] of Object.entries(DEFAULTS)) {
            try {
                settings.update(key, value);
            } catch (e) {
                console.warn('[Code Runner] reset failed for', key, e);
            }
        }
        window.showInformationMessage?.('Code Runner settings reset to defaults.') ||
            window.showErrorMessage?.('Code Runner settings reset.');
    };

    commands.registerCommand('coderunner.run', executeCode);
    commands.registerCommand('coderunner.resetSettings', resetSettings);

    const supportedLangs =
        'editorLangId == python || editorLangId == py || editorLangId == javascript || editorLangId == js || editorLangId == c || editorLangId == cpp || editorLangId == java || editorLangId == go || editorLangId == rust || editorLangId == rs || editorLangId == ruby || editorLangId == rb || editorLangId == php';

    const runMenu = menus.registerItem('editor/title', {
        id: 'run',
        label: 'Run Code',
        icon: 'play',
        order: -1000,
        when: supportedLangs,
        children: [
            {
                id: 'coderunner.run-action',
                label: 'Run with Code Runner',
                icon: 'play',
                order: 1,
                onClick: () => commands.executeCommand('coderunner.run'),
            },
        ],
    });

    context.subscriptions.push(runMenu);
}

export function deactivate() {
    console.log('[Code Runner] Shutting down.');
}

