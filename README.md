# Code Runner

Run C, C++, Python, JavaScript, TypeScript, Java, Kotlin, Dart, Go, Rust, Ruby, PHP, Shell/Bash, C#, Lua, Perl, R, Swift, Zig, Elixir, Haskell, Scala, Groovy, Julia, SQL, PowerShell, Nim, Clojure, OCaml, Erlang, F#, and Objective-C code instantly.

## Features

* **Instant Execution**: Run the active file with a single click or command.
* **Smart Auto-Setup**: Automatically detects if a compiler or runtime is missing and installs it via Alpine Linux (`apk`) or native Termux (`pkg`) with a live progress UI.
* **28+ Languages Supported**: Supports scripting, systems, JVM, functional, and data languages out of the box.
* **Run in Terminal**: Toggle between the read-only Output Panel or the Integrated Terminal for interactive `stdin` programs.
* **Custom Executor Map**: Override run commands per language or per file extension using `$dir`, `$fileName`, `$fileNameWithoutExt`, `$fullFileName`, and `$workspaceRoot`.
* **Process Management**: Kill a running process directly from the Output panel.

## Usage

1. Open a code file in a supported language.
2. Click the **Play** icon in the editor title bar.
3. If the language compiler or interpreter is not installed yet, Code Runner automatically installs it for you.
4. Alternatively, open the Command Palette and run **Run Code**.

## Supported Languages & Environments

* **Python**: `python3` / `python`
* **JavaScript**: `node`
* **TypeScript**: `tsx` / `ts-node` / `node --experimental-strip-types`
* **C / C++**: `gcc` / `g++` (Alpine) or `clang` / `clang++` (Native)
* **Java**: `javac` and `java`
* **Kotlin**: `kotlinc` and `java`
* **Dart**: `dart run`
* **Go**: `go run`
* **Rust**: `rustc`
* **Ruby**: `ruby`
* **PHP**: `php`
* **Shell / Bash**: `bash` / `sh`
* **C# / F#**: `mcs` + `mono` / `dotnet`
* **Lua**: `lua` / `lua5.4`
* **Perl**: `perl`
* **R**: `Rscript`
* **Swift**: `swift`
* **Zig**: `zig run`
* **Elixir**: `elixir`
* **Haskell**: `runhaskell`
* **Scala**: `scala`
* **Groovy**: `groovy`
* **Julia**: `julia`
* **SQL**: `sqlite3`
* **PowerShell**: `pwsh`
* **Nim**: `nim c -r`
* **Clojure**: `bb` / `clojure`
* **OCaml**: `ocaml`
* **Erlang**: `escript`
* **Objective-C**: `gcc` / `clang`