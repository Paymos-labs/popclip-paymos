import fs from "node:fs";
import path from "node:path";
import { types } from "node:util";
import vm from "node:vm";
import { createRequire } from "node:module";
import ts from "typescript";
import { parsePopClipHeader } from "./validate-directory.mjs";

const nodeRequire = createRequire(import.meta.url);

/**
 * Transpiles a TypeScript file in-memory to CommonJS so tests execute cleanly
 * across Node 20, Node 22, and Node 24 without temp build artifacts.
 */
function transpileTs(source, filePath) {
  const result = ts.transpileModule(source, {
    fileName: filePath,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
      strict: true,
    },
    reportDiagnostics: true,
  });

  if (result.diagnostics && result.diagnostics.length > 0) {
    const formatted = result.diagnostics
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))
      .join("; ");
    throw new Error(`TypeScript transpile error in ${filePath}: ${formatted}`);
  }
  return result.outputText;
}

/**
 * Loads `lib/paymos-conformance.ts` in Node's standard runtime (with `node:crypto`).
 */
export function loadConformanceModule(modulePath) {
  const resolved = path.resolve(modulePath);
  const source = fs.readFileSync(resolved, "utf8");
  const code = transpileTs(source, resolved);
  const moduleObj = { exports: {} };
  const fn = new Function("require", "module", "exports", "__filename", "__dirname", code);
  fn(nodeRequire, moduleObj, moduleObj.exports, resolved, path.dirname(resolved));
  return moduleObj.exports;
}

/**
 * Creates a sandboxed PopClip JavaScriptCore-like environment for testing a `.popclipext` package.
 * Intentionally omits `fetch`, `XMLHttpRequest`, `process`, `fs`, and shell helpers so tests
 * prove mechanically that offline extensions make zero network or OS calls.
 */
export function loadPopClipExtension(packageDir, entryFile = "Config.ts") {
  const resolvedPkgDir = path.resolve(packageDir);
  const entryPath = path.join(resolvedPkgDir, entryFile);
  const entrySource = fs.readFileSync(entryPath, "utf8");
  const header = entryFile === "Config.ts" ? parsePopClipHeader(entrySource) : null;

  const calls = {
    openUrl: [],
    copyText: [],
    pasteText: [],
    showText: [],
    showSuccess: 0,
    showFailure: 0,
    prints: [],
  };

  const state = {
    modifiers: {
      shift: false,
      control: false,
      option: false,
      command: false,
    },
    input: {
      text: "",
      matchedText: "",
      regexResult: null,
      html: "",
      xhtml: "",
      markdown: "",
      rtf: "",
      data: { urls: [], nonHttpUrls: [], emails: [], paths: [] },
      content: {},
      isUrl: false,
    },
    context: {
      hasFormatting: false,
      canPaste: true,
      canCopy: true,
      canCut: false,
      browserUrl: "",
      browserTitle: "",
      appName: "TestApp",
      appIdentifier: "com.example.testapp",
    },
    options: {},
    pasteboardText: "",
  };

  const popclipGlobal = {
    get modifiers() {
      return state.modifiers;
    },
    get input() {
      return state.input;
    },
    get context() {
      return state.context;
    },
    get options() {
      return state.options;
    },
    async openUrl(url, opts) {
      calls.openUrl.push({ url: typeof url === "string" ? url : url.href, options: opts ?? {} });
    },
    async copyText(text, opts) {
      state.pasteboardText = text;
      calls.copyText.push({ text, options: opts ?? {} });
    },
    async pasteText(text, opts) {
      calls.pasteText.push({ text, options: opts ?? {} });
    },
    showText(text, opts) {
      calls.showText.push({ text, options: opts ?? {} });
    },
    showSuccess() {
      calls.showSuccess += 1;
    },
    showFailure() {
      calls.showFailure += 1;
    },
  };

  const pasteboardGlobal = {
    get text() {
      return state.pasteboardText;
    },
    set text(value) {
      state.pasteboardText = String(value);
    },
  };

  const moduleCache = new Map();

  function resolveInsidePackage(fromDir, specifier) {
    if (specifier.startsWith("/")) {
      throw new Error(`PopClip sandbox blocks absolute require path: ${specifier}`);
    }
    const baseDir = specifier.startsWith("./") || specifier.startsWith("../") ? fromDir : resolvedPkgDir;
    const rawTarget = path.resolve(baseDir, specifier);
    const relative = path.relative(resolvedPkgDir, rawTarget);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error(`PopClip sandbox blocks package escape: ${specifier}`);
    }

    const candidates = path.extname(rawTarget)
      ? [rawTarget]
      : [`${rawTarget}.js`, `${rawTarget}.ts`, `${rawTarget}.json`];

    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
    throw new Error(`Module not found inside PopClip package: ${specifier}`);
  }

  const sandboxGlobals = {
    popclip: popclipGlobal,
    pasteboard: pasteboardGlobal,
    print: (...args) => {
      calls.prints.push(args.map(String).join(" "));
    },
    URL,
    URLSearchParams,
    Buffer,
    // Intentionally undefined: fetch, XMLHttpRequest, process, globalThis.fetch
    fetch: undefined,
    XMLHttpRequest: undefined,
  };

  const context = vm.createContext(sandboxGlobals);

  function loadFile(filePath) {
    const normalized = path.resolve(filePath);
    if (moduleCache.has(normalized)) {
      return moduleCache.get(normalized).exports;
    }

    if (normalized.endsWith(".json")) {
      const parsed = JSON.parse(fs.readFileSync(normalized, "utf8"));
      moduleCache.set(normalized, { exports: parsed });
      return parsed;
    }

    const source = fs.readFileSync(normalized, "utf8");
    const compiled = transpileTs(source, normalized);
    const mod = { exports: {} };
    moduleCache.set(normalized, mod);

    const localRequire = (specifier) => {
      const target = resolveInsidePackage(path.dirname(normalized), specifier);
      return loadFile(target);
    };

    const defineExtension = (ext) => {
      mod.exports = ext;
    };

    const wrapped = `(function(require, module, exports, defineExtension) {\n${compiled}\n})`;
    const script = new vm.Script(wrapped, { filename: normalized });
    const runner = script.runInContext(context);
    runner(localRequire, mod, mod.exports, defineExtension);
    return mod.exports;
  }

  const extension = loadFile(entryPath);

  function defaultOptions() {
    const opts = {};
    if (Array.isArray(extension?.options)) {
      for (const opt of extension.options) {
        if (opt.type === "boolean") {
          opts[opt.identifier] = opt.defaultValue ?? true;
        } else if (opt.type === "multiple") {
          opts[opt.identifier] = opt.defaultValue ?? (opt.values ? opt.values[0] : "");
        } else if (opt.type === "string" || opt.type === "secret") {
          opts[opt.identifier] = opt.defaultValue ?? "";
        }
      }
    }
    return opts;
  }

  function resetCalls() {
    calls.openUrl.length = 0;
    calls.copyText.length = 0;
    calls.pasteText.length = 0;
    calls.showText.length = 0;
    calls.showSuccess = 0;
    calls.showFailure = 0;
    calls.prints.length = 0;
  }

  function actionMatches(action, text, options = defaultOptions()) {
    if (Array.isArray(action.requirements)) {
      for (const req of action.requirements) {
        if (req === "text" && text.length === 0) {
          return false;
        }
        const optMatch = /^option-([^=]+)=(.*)$/.exec(req);
        if (optMatch) {
          const val = options[optMatch[1]];
          const rendered = typeof val === "boolean" ? (val ? "1" : "0") : String(val ?? "");
          if (rendered !== optMatch[2]) {
            return false;
          }
        }
      }
    }
    if (types.isRegExp(action.regex)) {
      action.regex.lastIndex = 0;
      const matched = action.regex.test(text);
      action.regex.lastIndex = 0;
      return matched;
    }
    return true;
  }

  async function invokeAction(identifier, text, overrides = {}) {
    resetCalls();
    const action = extension.actions.find((a) => a.identifier === identifier);
    if (!action) {
      throw new Error(`Unknown action identifier: ${identifier}`);
    }
    const mergedOptions = { ...defaultOptions(), ...(overrides.options ?? {}) };
    state.options = mergedOptions;
    state.modifiers = {
      shift: false,
      control: false,
      option: false,
      command: false,
      ...(overrides.modifiers ?? {}),
    };
    state.context = {
      ...state.context,
      canPaste: true,
      ...(overrides.context ?? {}),
    };
    let regexResult = null;
    let matchedText = text;
    if (types.isRegExp(action.regex)) {
      action.regex.lastIndex = 0;
      regexResult = action.regex.exec(text);
      action.regex.lastIndex = 0;
      if (regexResult) {
        matchedText = regexResult[0];
      }
    }
    state.input = {
      ...state.input,
      text,
      matchedText,
      regexResult,
    };

    await action.code(state.input, mergedOptions, state.context);
    return {
      openUrl: [...calls.openUrl],
      copyText: [...calls.copyText],
      pasteText: [...calls.pasteText],
      showText: [...calls.showText],
      showSuccess: calls.showSuccess,
      showFailure: calls.showFailure,
      prints: [...calls.prints],
    };
  }

  return {
    header,
    extension,
    calls,
    sandboxGlobals,
    defaultOptions,
    actionMatches,
    invokeAction,
  };
}
