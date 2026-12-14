// src/main.js — Code Runner (pkg / apk auto-detect for MS Code)
import { window, workspace, commands, tasks, menus, terminalSwitch } from '@mscode/api';

const ongoingInstallations = new Map();

/** Cached: 'pkg' | 'apk' | null */
let detectedPm = undefined;

/** Languages already verified present this session (skip slow --version every run). */
const readyLangs = new Set();

/**
 * Per-language terminal policy (Code Runner defaults).
 * - All languages support running on whichever terminal the user currently selected (`proot` or `native`).
 * - Only `kotlin`, `rust`, and `dart` show a soft pre-run preference popup when the current terminal
 *   differs from their preferred backend (user can always ignore and continue on the current terminal).
 * - All other languages (including `python`, `java`, `c`, `cpp`, `js`, `ts`, etc.) NEVER show a pre-run
 *   popup — they run directly on the selected terminal, and only offer "Try on <other>" if an error occurs.
 * - Choosing an alternate terminal NEVER mutates global `terminal.defaultExecMode`.
 */
export const LANG_TERMINAL_POLICY = {
    python:       { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    py:           { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    kotlin:       { backends: ['native', 'proot'], preferred: 'native',  preRunOffer: true  },
    kt:           { backends: ['native', 'proot'], preferred: 'native',  preRunOffer: true  },
    rust:         { backends: ['proot', 'native'], preferred: 'proot',   preRunOffer: true  },
    rs:           { backends: ['proot', 'native'], preferred: 'proot',   preRunOffer: true  },
    dart:         { backends: ['native', 'proot'], preferred: 'native',  preRunOffer: true  },
    java:         { backends: ['native', 'proot'], preferred: undefined, preRunOffer: false },
    scala:        { backends: ['native', 'proot'], preferred: undefined, preRunOffer: false },
    groovy:       { backends: ['native', 'proot'], preferred: undefined, preRunOffer: false },
    clojure:      { backends: ['native', 'proot'], preferred: undefined, preRunOffer: false },
    clj:          { backends: ['native', 'proot'], preferred: undefined, preRunOffer: false },
    javascript:   { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    js:           { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    typescript:   { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    ts:           { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    c:            { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    cpp:          { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    'objective-c':{ backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    objc:         { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    go:           { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    ruby:         { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    rb:           { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    php:          { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    shellscript:  { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    bash:         { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    sh:           { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    zsh:          { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    csharp:       { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    cs:           { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    fsharp:       { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    fs:           { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    lua:          { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    perl:         { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    pl:           { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    r:            { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    swift:        { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    zig:          { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    elixir:       { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    ex:           { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    haskell:      { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    hs:           { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    julia:        { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    jl:           { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    sql:          { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    powershell:   { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    ps1:          { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    nim:          { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    ocaml:        { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    ml:           { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    erlang:       { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
    erl:          { backends: ['proot', 'native'], preferred: undefined, preRunOffer: false },
};

export function langPolicy(langId) {
    const p = LANG_TERMINAL_POLICY[langId] || {
        backends: ['proot', 'native'],
        preferred: undefined,
        preRunOffer: false,
    };
    return p;
}

function getFileExtensionFromName(fileName, langId) {
    if (fileName && fileName.includes('.')) {
        return '.' + fileName.split('.').pop().toLowerCase();
    }
    return langId ? `.${langId}` : '';
}

/**
 * Resolve which terminal backend to use for this language run WITHOUT mutating global terminal settings.
 * - Active session override for `fileExt` wins silently.
 * - Only Kotlin, Rust, and Dart offer a pre-run preference popup (user can ignore and run on current).
 * - All other languages run directly on the currently selected terminal.
 */
async function resolveBackendForLang(langId, fileExt) {
    const policy = langPolicy(langId);

    if (terminalSwitch && typeof terminalSwitch.resolveBackend === 'function') {
        const isKotlin = langId === 'kotlin' || langId === 'kt';
        const isRust = langId === 'rust' || langId === 'rs';
        const isDart = langId === 'dart';

        let softMessage;
        if (isKotlin) {
            softMessage =
                'Kotlin runs faster and more reliably on Android (Native).\n\n' +
                'Use Android (Native) for this file, or ignore and continue on Linux (Alpine)?\n' +
                'Your default terminal setting will NOT be changed.';
        } else if (isRust) {
            softMessage =
                'Rust compiles more reliably on Linux (Alpine).\n\n' +
                'Use Linux (Alpine) for this file, or continue on your current terminal?\n' +
                'Your default terminal setting will NOT be changed.';
        } else if (isDart) {
            softMessage =
                'Dart SDK works best on Android (Native).\n\n' +
                'Use Android (Native) for this file, or continue on your current terminal?\n' +
                'Your default terminal setting will NOT be changed.';
        }

        const r = await terminalSwitch.resolveBackend({
            backends: policy.backends,
            preferred: policy.preferred,
            preRunOffer: policy.preRunOffer,
            fileExtension: fileExt,
            confirm: true,
            title: 'Code Runner',
            softMessage,
        });
        if (r?.cancelled) return null;
        return r.backend || (await preferredBackend());
    }

    return await preferredBackend();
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
            typescript: {
                checkCmd: 'command -v tsx >/dev/null 2>&1 || command -v ts-node >/dev/null 2>&1 || (node --version >/dev/null 2>&1 && node -e "process.exit(Number(process.versions.node.split(\'.\')[0]) >= 22 ? 0 : 1)")',
                installCmd: 'apk update && apk add --no-cache nodejs npm && npm install -g tsx',
                runCmd: (ctx) =>
                    `if command -v tsx >/dev/null 2>&1; then tsx "${ctx.filePath}"; ` +
                    `elif command -v ts-node >/dev/null 2>&1; then ts-node "${ctx.filePath}"; ` +
                    `else node --experimental-strip-types "${ctx.filePath}"; fi`,
                displayCmd: (ctx) => `tsx "${ctx.fileName}"`,
                pkgName: 'TypeScript (tsx / Node.js)',
            },
            shellscript: {
                checkCmd: 'command -v bash >/dev/null 2>&1 || command -v sh >/dev/null 2>&1',
                installCmd: 'apk update && apk add --no-cache bash',
                runCmd: (ctx) => `if command -v bash >/dev/null 2>&1; then bash "${ctx.filePath}"; else sh "${ctx.filePath}"; fi`,
                displayCmd: (ctx) => `bash "${ctx.fileName}"`,
                pkgName: 'Bash / Shell',
            },
            dart: {
                checkCmd: 'dart --version',
                installCmd: 'apk update && (apk add --no-cache dart-sdk || apk add --no-cache dart)',
                runCmd: (ctx) => `dart run "${ctx.filePath}"`,
                pkgName: 'Dart SDK',
            },
            kotlin: {
                checkCmd: 'kotlinc -version',
                installCmd: 'apk update && apk add --no-cache openjdk17-jdk kotlin',
                runCmd: (ctx) => {
                    if (ctx.fileName.endsWith('.kts')) {
                        return `cd "${ctx.dir}" && kotlinc -J-Dkotlin.colors.enabled=false -J-Djansi.mode=strip -script "${ctx.fileName}"`;
                    }
                    return (
                        `cd "${ctx.dir}" && ( _kd="/tmp/mscode_kt_$$"; rm -rf "$_kd" && mkdir -p "$_kd" && ` +
                        `kotlinc -J-XX:+TieredCompilation -J-XX:TieredStopAtLevel=1 -J-Dkotlin.colors.enabled=false -J-Djansi.mode=strip "${ctx.fileName}" -d "$_kd" || { _st=$?; rm -rf "$_kd"; exit $_st; }; ` +
                        `_kc=$(find "$_kd" -name '*Kt.class' ! -name '*$*' 2>/dev/null | head -1); ` +
                        `[ -n "$_kc" ] || _kc=$(find "$_kd" -name '*.class' ! -name '*$*' 2>/dev/null | head -1); ` +
                        `_kc=$(printf '%s' "\${_kc#$_kd/}" | sed 's/\\.class$//; s/\\//./g'); ` +
                        `_klib=""; for _d in "\${KOTLIN_HOME:-}/lib" /usr/share/kotlin/lib /usr/lib/kotlin/lib; do [ -f "$_d/kotlin-stdlib.jar" ] && _klib="$_d" && break; done; ` +
                        `if [ -n "$_klib" ]; then java -XX:+TieredCompilation -XX:TieredStopAtLevel=1 -cp "$_kd:$_klib/kotlin-stdlib.jar:$_klib/kotlin-reflect.jar" "$_kc"; else kotlin -cp "$_kd" "$_kc"; fi; ` +
                        `_st=$?; rm -rf "$_kd"; exit $_st )`
                    );
                },
                terminalCmd: (ctx) => {
                    if (ctx.fileName.endsWith('.kts')) {
                        return `cd "${ctx.dir}" && kotlinc -script "${ctx.fileName}"`;
                    }
                    return (
                        `cd "${ctx.dir}" && ( _kd="/tmp/mscode_kt_$$"; rm -rf "$_kd" && mkdir -p "$_kd" && ` +
                        `kotlinc -J-XX:+TieredCompilation -J-XX:TieredStopAtLevel=1 -J-Dkotlin.colors.enabled=false -J-Djansi.mode=strip "${ctx.fileName}" -d "$_kd" || { _st=$?; rm -rf "$_kd"; exit $_st; }; ` +
                        `_kc=$(find "$_kd" -name '*Kt.class' ! -name '*$*' 2>/dev/null | head -1); ` +
                        `[ -n "$_kc" ] || _kc=$(find "$_kd" -name '*.class' ! -name '*$*' 2>/dev/null | head -1); ` +
                        `_kc=$(printf '%s' "\${_kc#$_kd/}" | sed 's/\\.class$//; s/\\//./g'); ` +
                        `_klib=""; for _d in "\${KOTLIN_HOME:-}/lib" /usr/share/kotlin/lib /usr/lib/kotlin/lib; do [ -f "$_d/kotlin-stdlib.jar" ] && _klib="$_d" && break; done; ` +
                        `if [ -n "$_klib" ]; then java -XX:+TieredCompilation -XX:TieredStopAtLevel=1 -cp "$_kd:$_klib/kotlin-stdlib.jar:$_klib/kotlin-reflect.jar" "$_kc"; else kotlin -cp "$_kd" "$_kc"; fi; ` +
                        `_st=$?; rm -rf "$_kd"; exit $_st )`
                    );
                },
                displayCmd: (ctx) =>
                    ctx.fileName.endsWith('.kts')
                        ? `cd "${ctx.dir}" && kotlinc -script "${ctx.fileName}"`
                        : `cd "${ctx.dir}" && kotlinc "${ctx.fileName}" && java -cp ... "${ctx.fileNameNoExt}Kt"`,
                pkgName: 'Kotlin (kotlinc)',
            },
            csharp: {
                checkCmd: 'command -v dotnet >/dev/null 2>&1 || (command -v mcs >/dev/null 2>&1 && command -v mono >/dev/null 2>&1)',
                installCmd: 'apk update && (apk add --no-cache dotnet8-sdk || apk add --no-cache mono)',
                runCmd: (ctx) =>
                    `cd "${ctx.dir}" && if command -v mcs >/dev/null 2>&1; then mcs -out:/tmp/cs_out.exe "${ctx.fileName}" && mono /tmp/cs_out.exe; ` +
                    `else dotnet run "${ctx.fileName}"; fi`,
                displayCmd: (ctx) => `mcs "${ctx.fileName}" && mono /tmp/cs_out.exe`,
                pkgName: 'C# (.NET / Mono)',
            },
            fsharp: {
                checkCmd: 'dotnet --version',
                installCmd: 'apk update && apk add --no-cache dotnet8-sdk',
                runCmd: (ctx) => `dotnet fsi "${ctx.filePath}"`,
                pkgName: 'F# (.NET FSI)',
            },
            lua: {
                checkCmd: 'lua -v || lua5.4 -v',
                installCmd: 'apk update && apk add --no-cache lua5.4',
                runCmd: (ctx) => `if command -v lua >/dev/null 2>&1; then lua "${ctx.filePath}"; else lua5.4 "${ctx.filePath}"; fi`,
                displayCmd: (ctx) => `lua "${ctx.fileName}"`,
                pkgName: 'Lua',
            },
            perl: {
                checkCmd: 'perl --version',
                installCmd: 'apk update && apk add --no-cache perl',
                runCmd: (ctx) => `perl "${ctx.filePath}"`,
                pkgName: 'Perl',
            },
            r: {
                checkCmd: 'Rscript --version',
                installCmd: 'apk update && apk add --no-cache R',
                runCmd: (ctx) => `Rscript "${ctx.filePath}"`,
                pkgName: 'R (Rscript)',
            },
            swift: {
                checkCmd: 'swift --version',
                installCmd: 'apk update && apk add --no-cache swift',
                runCmd: (ctx) => `swift "${ctx.filePath}"`,
                pkgName: 'Swift',
            },
            zig: {
                checkCmd: 'zig version',
                installCmd: 'apk update && apk add --no-cache zig',
                runCmd: (ctx) => `cd "${ctx.dir}" && zig run "${ctx.fileName}"`,
                pkgName: 'Zig',
            },
            elixir: {
                checkCmd: 'elixir --version',
                installCmd: 'apk update && apk add --no-cache elixir',
                runCmd: (ctx) => `elixir "${ctx.filePath}"`,
                pkgName: 'Elixir',
            },
            haskell: {
                checkCmd: 'runhaskell --version || ghc --version',
                installCmd: 'apk update && apk add --no-cache ghc',
                runCmd: (ctx) => `cd "${ctx.dir}" && runhaskell "${ctx.fileName}"`,
                pkgName: 'Haskell (GHC)',
            },
            scala: {
                checkCmd: 'scala -version',
                installCmd: 'apk update && apk add --no-cache openjdk17-jdk scala',
                runCmd: (ctx) => `cd "${ctx.dir}" && scala "${ctx.fileName}"`,
                pkgName: 'Scala',
            },
            groovy: {
                checkCmd: 'groovy --version',
                installCmd: 'apk update && apk add --no-cache openjdk17-jdk groovy',
                runCmd: (ctx) => `groovy "${ctx.filePath}"`,
                pkgName: 'Groovy',
            },
            julia: {
                checkCmd: 'julia --version',
                installCmd: 'apk update && apk add --no-cache julia',
                runCmd: (ctx) => `julia "${ctx.filePath}"`,
                pkgName: 'Julia',
            },
            sql: {
                checkCmd: 'sqlite3 --version',
                installCmd: 'apk update && apk add --no-cache sqlite',
                runCmd: (ctx) => `sqlite3 -header -column :memory: < "${ctx.filePath}"`,
                displayCmd: (ctx) => `sqlite3 :memory: < "${ctx.fileName}"`,
                pkgName: 'SQLite3',
            },
            powershell: {
                checkCmd: 'pwsh --version',
                installCmd: 'apk update && apk add --no-cache powershell',
                runCmd: (ctx) => `pwsh -NoLogo -File "${ctx.filePath}"`,
                pkgName: 'PowerShell (pwsh)',
            },
            nim: {
                checkCmd: 'nim --version',
                installCmd: 'apk update && apk add --no-cache nim',
                runCmd: (ctx) => `cd "${ctx.dir}" && nim c -r --hints:off -o:/tmp/nim_out "${ctx.fileName}"`,
                pkgName: 'Nim',
            },
            clojure: {
                checkCmd: 'command -v clojure >/dev/null 2>&1 || command -v bb >/dev/null 2>&1',
                installCmd: 'apk update && apk add --no-cache openjdk17-jdk clojure',
                runCmd: (ctx) =>
                    `if command -v bb >/dev/null 2>&1; then bb "${ctx.filePath}"; else clojure -M "${ctx.filePath}"; fi`,
                pkgName: 'Clojure',
            },
            ocaml: {
                checkCmd: 'ocaml -version',
                installCmd: 'apk update && apk add --no-cache ocaml',
                runCmd: (ctx) => `ocaml "${ctx.filePath}"`,
                pkgName: 'OCaml',
            },
            erlang: {
                checkCmd: 'escript -version || erl -version',
                installCmd: 'apk update && apk add --no-cache erlang',
                runCmd: (ctx) => `escript "${ctx.filePath}"`,
                pkgName: 'Erlang',
            },
            'objective-c': {
                checkCmd: 'gcc --version',
                installCmd: 'apk update && apk add --no-cache gcc gcc-objc gnustep-base-dev',
                runCmd: (ctx) => `cd "${ctx.dir}" && gcc "${ctx.fileName}" -lobjc -o /tmp/objc_out && /tmp/objc_out`,
                pkgName: 'Objective-C (gcc)',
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
            runCmd: (ctx) =>
                `cd "${ctx.dir}" && OUT="\${TMPDIR:-\$PREFIX/tmp}/rust_out" && rustc "${ctx.fileName}" -o "\$OUT" && (chmod 755 "\$OUT" 2>/dev/null || true) && LK="\${MSCODE_LINKER:-/system/bin/linker64}" && if [ -x "\$LK" ]; then "\$LK" "\$OUT"; else "\$OUT"; fi`,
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
        typescript: {
            checkCmd: 'command -v tsx >/dev/null 2>&1 || command -v ts-node >/dev/null 2>&1 || (node --version >/dev/null 2>&1 && node -e "process.exit(Number(process.versions.node.split(\'.\')[0]) >= 22 ? 0 : 1)")',
            installCmd: 'pkg install nodejs && npm install -g tsx',
            runCmd: (ctx) =>
                `if command -v tsx >/dev/null 2>&1; then tsx "${ctx.filePath}"; ` +
                `elif command -v ts-node >/dev/null 2>&1; then ts-node "${ctx.filePath}"; ` +
                `else node --experimental-strip-types "${ctx.filePath}"; fi`,
            displayCmd: (ctx) => `tsx "${ctx.fileName}"`,
            pkgName: 'TypeScript (tsx / Node.js)',
        },
        shellscript: {
            checkCmd: 'command -v bash >/dev/null 2>&1 || command -v sh >/dev/null 2>&1',
            installCmd: 'pkg install bash',
            runCmd: (ctx) => `if command -v bash >/dev/null 2>&1; then bash "${ctx.filePath}"; else sh "${ctx.filePath}"; fi`,
            displayCmd: (ctx) => `bash "${ctx.fileName}"`,
            pkgName: 'Bash / Shell',
        },
        dart: {
            checkCmd: 'dart --version',
            installCmd: 'pkg install dart',
            runCmd: (ctx) => `dart run "${ctx.filePath}"`,
            pkgName: 'Dart SDK',
        },
        kotlin: {
            checkCmd: 'kotlinc -version',
            installCmd: 'pkg install kotlin',
            runCmd: (ctx) => {
                if (ctx.fileName.endsWith('.kts')) {
                    return `cd "${ctx.dir}" && kotlinc -script "${ctx.fileName}"`;
                }
                return (
                    `cd "${ctx.dir}" && ( _kd="\${TMPDIR:-\$PREFIX/tmp}/mscode_kt_$$"; rm -rf "$_kd" && mkdir -p "$_kd" && ` +
                    `kotlinc "${ctx.fileName}" -d "$_kd" || { _st=$?; rm -rf "$_kd"; exit $_st; }; ` +
                    `_kc=$(find "$_kd" -name '*Kt.class' ! -name '*$*' 2>/dev/null | head -1); ` +
                    `[ -n "$_kc" ] || _kc=$(find "$_kd" -name '*.class' ! -name '*$*' 2>/dev/null | head -1); ` +
                    `_kc=$(printf '%s' "\${_kc#$_kd/}" | sed 's/\\.class$//; s/\\//./g'); ` +
                    `_klib=""; for _d in "\${KOTLIN_HOME:-}/lib" "$PREFIX/opt/kotlin/lib" "$PREFIX/share/kotlin/lib"; do [ -f "$_d/kotlin-stdlib.jar" ] && _klib="$_d" && break; done; ` +
                    `if [ -n "$_klib" ]; then java -XX:+TieredCompilation -XX:TieredStopAtLevel=1 -cp "$_kd:$_klib/kotlin-stdlib.jar:$_klib/kotlin-reflect.jar" "$_kc"; else kotlin -cp "$_kd" "$_kc"; fi; ` +
                    `_st=$?; rm -rf "$_kd"; exit $_st )`
                );
            },
            displayCmd: (ctx) =>
                ctx.fileName.endsWith('.kts')
                    ? `cd "${ctx.dir}" && kotlinc -script "${ctx.fileName}"`
                    : `cd "${ctx.dir}" && kotlinc "${ctx.fileName}" && java -cp ... "${ctx.fileNameNoExt}Kt"`,
            pkgName: 'Kotlin (kotlinc)',
        },
        csharp: {
            checkCmd: 'command -v dotnet >/dev/null 2>&1 || (command -v mcs >/dev/null 2>&1 && command -v mono >/dev/null 2>&1)',
            installCmd: 'pkg install mono',
            runCmd: (ctx) =>
                `cd "${ctx.dir}" && if command -v mcs >/dev/null 2>&1; then mcs -out:"\${TMPDIR:-\$PREFIX/tmp}/cs_out.exe" "${ctx.fileName}" && mono "\${TMPDIR:-\$PREFIX/tmp}/cs_out.exe"; ` +
                `else dotnet run "${ctx.fileName}"; fi`,
            pkgName: 'C# (Mono / .NET)',
        },
        fsharp: {
            checkCmd: 'dotnet --version',
            installCmd: 'pkg install dotnet',
            runCmd: (ctx) => `dotnet fsi "${ctx.filePath}"`,
            pkgName: 'F# (.NET FSI)',
        },
        lua: {
            checkCmd: 'lua -v',
            installCmd: 'pkg install lua54',
            runCmd: (ctx) => `lua "${ctx.filePath}"`,
            pkgName: 'Lua',
        },
        perl: {
            checkCmd: 'perl --version',
            installCmd: 'pkg install perl',
            runCmd: (ctx) => `perl "${ctx.filePath}"`,
            pkgName: 'Perl',
        },
        r: {
            checkCmd: 'Rscript --version',
            installCmd: 'pkg install r-base',
            runCmd: (ctx) => `Rscript "${ctx.filePath}"`,
            pkgName: 'R (Rscript)',
        },
        swift: {
            checkCmd: 'swift --version',
            installCmd: 'pkg install swift',
            runCmd: (ctx) => `swift "${ctx.filePath}"`,
            pkgName: 'Swift',
        },
        zig: {
            checkCmd: 'zig version',
            installCmd: 'pkg install zig',
            runCmd: (ctx) => `cd "${ctx.dir}" && zig run "${ctx.fileName}"`,
            pkgName: 'Zig',
        },
        elixir: {
            checkCmd: 'elixir --version',
            installCmd: 'pkg install elixir',
            runCmd: (ctx) => `elixir "${ctx.filePath}"`,
            pkgName: 'Elixir',
        },
        haskell: {
            checkCmd: 'runhaskell --version || ghc --version',
            installCmd: 'pkg install ghc',
            runCmd: (ctx) => `cd "${ctx.dir}" && runhaskell "${ctx.fileName}"`,
            pkgName: 'Haskell (GHC)',
        },
        scala: {
            checkCmd: 'scala -version',
            installCmd: 'pkg install scala',
            runCmd: (ctx) => `cd "${ctx.dir}" && scala "${ctx.fileName}"`,
            pkgName: 'Scala',
        },
        groovy: {
            checkCmd: 'groovy --version',
            installCmd: 'pkg install groovy',
            runCmd: (ctx) => `groovy "${ctx.filePath}"`,
            pkgName: 'Groovy',
        },
        julia: {
            checkCmd: 'julia --version',
            installCmd: 'pkg install julia',
            runCmd: (ctx) => `julia "${ctx.filePath}"`,
            pkgName: 'Julia',
        },
        sql: {
            checkCmd: 'sqlite3 --version',
            installCmd: 'pkg install sqlite',
            runCmd: (ctx) => `sqlite3 -header -column :memory: < "${ctx.filePath}"`,
            displayCmd: (ctx) => `sqlite3 :memory: < "${ctx.fileName}"`,
            pkgName: 'SQLite3',
        },
        powershell: {
            checkCmd: 'pwsh --version',
            installCmd: 'pkg install powershell',
            runCmd: (ctx) => `pwsh -NoLogo -File "${ctx.filePath}"`,
            pkgName: 'PowerShell (pwsh)',
        },
        nim: {
            checkCmd: 'nim --version',
            installCmd: 'pkg install nim',
            runCmd: (ctx) => `cd "${ctx.dir}" && nim c -r --hints:off -o:"\${TMPDIR:-\$PREFIX/tmp}/nim_out" "${ctx.fileName}"`,
            pkgName: 'Nim',
        },
        clojure: {
            checkCmd: 'command -v clojure >/dev/null 2>&1 || command -v bb >/dev/null 2>&1',
            installCmd: 'pkg install clojure',
            runCmd: (ctx) =>
                `if command -v bb >/dev/null 2>&1; then bb "${ctx.filePath}"; else clojure -M "${ctx.filePath}"; fi`,
            pkgName: 'Clojure',
        },
        ocaml: {
            checkCmd: 'ocaml -version',
            installCmd: 'pkg install ocaml',
            runCmd: (ctx) => `ocaml "${ctx.filePath}"`,
            pkgName: 'OCaml',
        },
        erlang: {
            checkCmd: 'escript -version || erl -version',
            installCmd: 'pkg install erlang',
            runCmd: (ctx) => `escript "${ctx.filePath}"`,
            pkgName: 'Erlang',
        },
        'objective-c': {
            checkCmd: 'clang --version',
            installCmd: 'pkg install clang',
            runCmd: (ctx) =>
                `cd "${ctx.dir}" && OUT="\${TMPDIR:-\$PREFIX/tmp}/objc_out" && clang "${ctx.fileName}" -lobjc -o "\$OUT" && (chmod 755 "\$OUT" 2>/dev/null || true) && LK="\${MSCODE_LINKER:-/system/bin/linker64}" && if [ -x "\$LK" ]; then "\$LK" "\$OUT"; else "\$OUT"; fi`,
            pkgName: 'Objective-C (clang)',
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
        base.ts = base.typescript;
        base.rs = base.rust;
        base.rb = base.ruby;
        base.sh = base.shellscript;
        base.bash = base.shellscript;
        base.zsh = base.shellscript;
        base.kt = base.kotlin;
        base.cs = base.csharp;
        base.fs = base.fsharp;
        base.pl = base.perl;
        base.ex = base.elixir;
        base.hs = base.haskell;
        base.jl = base.julia;
        base.ps1 = base.powershell;
        base.clj = base.clojure;
        base.ml = base.ocaml;
        base.erl = base.erlang;
        base.objc = base['objective-c'];
        return base[langId] || null;
    }

    /** Apply user executorMap template placeholders. */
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

    const LANG_ALIASES = {
        py: 'python',
        js: 'javascript',
        ts: 'typescript',
        rs: 'rust',
        rb: 'ruby',
        sh: 'shellscript',
        bash: 'shellscript',
        zsh: 'shellscript',
        kt: 'kotlin',
        cs: 'csharp',
        fs: 'fsharp',
        pl: 'perl',
        ex: 'elixir',
        hs: 'haskell',
        jl: 'julia',
        ps1: 'powershell',
        clj: 'clojure',
        ml: 'ocaml',
        erl: 'erlang',
        objc: 'objective-c',
    };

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
        const alias = LANG_ALIASES[langId] || langId;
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

    async function ensureEnvironment(langId, backend) {
        const readyKey = `${langId}:${backend}`;
        if (readyLangs.has(readyKey)) return { ok: true };

        if (ongoingInstallations.has(readyKey)) {
            console.log(`[Code Runner] Setup for ${readyKey} already in progress…`);
            return ongoingInstallations.get(readyKey);
        }

        const setupPromise = (async () => {
            try {
                const config = await getLangConfig(langId, backend);
                if (!config) return { ok: false, error: `Unsupported language '${langId}'` };

                const checkTask = execTask(config.checkCmd, '/', () => {}, backend);
                const checkResult = await checkTask.result;
                if (checkResult && checkResult.exitCode === 0) {
                    readyLangs.add(readyKey);
                    return { ok: true };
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

                let installLog = '';
                const installTask = execTask(config.installCmd, '/', (data) => {
                    installLog += data;
                    if (installLog.length > 4096) installLog = installLog.slice(-2048);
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
                    let recheckOut = '';
                    const recheck = await execTask(config.checkCmd, '/', (d) => {
                        recheckOut += d;
                    }, backend).result;
                    if (recheck && recheck.exitCode === 0) {
                        progress.done(`${config.pkgName} installed!`);
                        setupOut.appendLine(`\n[Done] ${config.pkgName} setup completed.`);
                        readyLangs.add(readyKey);
                        return { ok: true };
                    }
                    progress.error('Installed but check failed');
                    const errMsg = `Package installed but check failed: ${config.checkCmd}`;
                    setupOut.appendLine(`\n[Error] ${errMsg}`);
                    if (recheckOut.trim()) {
                        setupOut.appendLine(recheckOut.trim());
                    }
                    return { ok: false, error: recheckOut.trim() || errMsg };
                }

                progress.error('Setup Failed');
                const failLine = `Installation failed (exit ${installResult ? installResult.exitCode : 'unknown'}).`;
                setupOut.appendLine(`\n[Error] ${failLine}`);
                const lastLine = installLog.trim().split('\n').slice(-2).join(' ').trim();
                return { ok: false, error: lastLine || failLine };
            } catch (err) {
                console.error('[Code Runner] Environment setup error:', err);
                return { ok: false, error: err?.message || String(err) };
            } finally {
                ongoingInstallations.delete(readyKey);
            }
        })();

        ongoingInstallations.set(readyKey, setupPromise);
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
            kotlin: 'native',
            scala: 'native',
            groovy: 'native',
            clojure: 'native',
            javascript: 'proot',
            typescript: 'proot',
            c: 'proot',
            cpp: 'proot',
            go: 'proot',
            rust: 'proot',
            ruby: 'proot',
            php: 'proot',
            shellscript: 'proot',
            dart: 'proot',
            csharp: 'proot',
            lua: 'proot',
            perl: 'proot',
            r: 'proot',
            swift: 'proot',
            zig: 'proot',
            elixir: 'proot',
            haskell: 'proot',
            julia: 'proot',
            sql: 'proot',
            powershell: 'proot',
            nim: 'proot',
            ocaml: 'proot',
            erlang: 'proot',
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
        const fileExt = getFileExtensionFromName(fileName, langId);

        const settings = workspace.getConfiguration('coderunner');
        const forcedLang = (settings.get('defaultLanguage', '') || '').trim().toLowerCase();
        if (forcedLang) langId = forcedLang;

        const customCwd = (settings.get('cwd', '') || '').trim();
        if (customCwd) dir = customCwd;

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

        // Resolve backend without mutating global terminal settings
        let backend = await resolveBackendForLang(langId, fileExt);
        if (!backend) {
            return window.showInformationMessage?.('Code Runner cancelled.') || undefined;
        }

        const runAttempt = async (targetBackend, allowFallbackOnError) => {
            const config = await getLangConfig(langId, targetBackend);
            if (!config) {
                window.showErrorMessage(`Language '${langId}' not supported by Code Runner.`);
                return;
            }

            const envRes = await ensureEnvironment(langId, targetBackend);
            if (!envRes?.ok) {
                if (allowFallbackOnError && typeof terminalSwitch?.offerFallbackOnError === 'function') {
                    const retry = await terminalSwitch.offerFallbackOnError({
                        currentBackend: targetBackend,
                        fileExtension: fileExt,
                        title: `Code Runner (${config.pkgName})`,
                        errorSummary: envRes?.error,
                    });
                    if (retry?.retry) {
                        return await runAttempt(retry.backend, false);
                    }
                }
                window.showErrorMessage(`Failed to prepare ${config.pkgName}. Check Output panel.`);
                return;
            }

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
                await runInIntegratedTerminal(cmd, settings, targetBackend);
                return;
            }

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
            let capturedRunOut = '';

            const task = execTask(cmd, '/', (data) => {
                capturedRunOut += data;
                if (capturedRunOut.length > 8192) capturedRunOut = capturedRunOut.slice(-4096);
                filter(data, (s) => out.append(s));
            }, targetBackend);

            out.onDidKill(() => {
                task.kill();
                out.appendLine(`\n[Process Killed by User]`);
            });

            const { exitCode } = await task.result;
            out.clearKillHandler();

            filter('\n', (s) => out.append(s));

            if (showDone) {
                const timeTaken = ((Date.now() - startTime) / 1000).toFixed(3);
                out.appendLine(`\n[Done] exited with code=${exitCode} in ${timeTaken} seconds`);
            }

            // If runtime/linker/tool failed on current backend, offer "Try on <other>" with session checkbox
            const isRuntimeEnvFailure =
                exitCode !== 0 &&
                (exitCode === 127 ||
                    exitCode === 126 ||
                    /CANNOT LINK|dlopen failed|not found|Exec format error|Permission denied/i.test(capturedRunOut));

            if (
                isRuntimeEnvFailure &&
                allowFallbackOnError &&
                typeof terminalSwitch?.offerFallbackOnError === 'function'
            ) {
                const retry = await terminalSwitch.offerFallbackOnError({
                    currentBackend: targetBackend,
                    fileExtension: fileExt,
                    title: `Code Runner (${config.pkgName})`,
                    errorSummary: capturedRunOut.trim().split('\n').slice(-2).join(' '),
                });
                if (retry?.retry) {
                    return await runAttempt(retry.backend, false);
                }
            }
        };

        await runAttempt(backend, true);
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

    const supportedLangs = [
        'python', 'py', 'javascript', 'js', 'typescript', 'ts',
        'c', 'cpp', 'objective-c', 'objc',
        'java', 'kotlin', 'kt', 'scala', 'groovy', 'clojure', 'clj',
        'dart', 'go', 'rust', 'rs', 'ruby', 'rb', 'php',
        'shellscript', 'bash', 'sh', 'shell', 'zsh',
        'csharp', 'cs', 'fsharp', 'fs',
        'lua', 'perl', 'pl', 'r', 'swift', 'zig',
        'elixir', 'ex', 'haskell', 'hs', 'julia', 'jl',
        'sql', 'powershell', 'ps1', 'nim', 'ocaml', 'ml', 'erlang', 'erl',
    ]
        .map((id) => `editorLangId == ${id}`)
        .join(' || ');

    const runMenu = menus.registerItem('editor/title', {
        id: 'run',
        label: 'Run Code',
        icon: 'play',
        order: -1000,
        showOnlyWhenSubOptionAvailable: true,
        children: [
            {
                id: 'coderunner.run-action',
                label: 'Run with Code Runner',
                icon: 'play',
                order: 1,
                when: supportedLangs,
                onClick: () => commands.executeCommand('coderunner.run'),
            },
        ],
    });

    context.subscriptions.push(runMenu);
}

export function deactivate() {
    console.log('[Code Runner] Shutting down.');
}

