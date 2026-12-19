import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const MAX_FILE_COUNT = 100;
const MAX_SINGLE_FILE_BYTES = 1_048_576; // 1 MiB
const MAX_TOTAL_BYTES = 2_097_152; // 2 MiB
const VALID_IDENTIFIER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;
const DOUBLE_SEPARATOR_RE = /[.-]{2}/;
const RESERVED_IDENTIFIER_PREFIXES = ["com.pilotmoon.", "app.popclip."];
const REMOTE_IMAGE_MD_RE = /!\[[^\]]*\]\(\s*https?:\/\//i;
const REMOTE_IMAGE_HTML_RE = /<img\b[^>]*\bsrc\s*=\s*["']https?:\/\//i;

/**
 * Extracts the `// #popclip` YAML comment header from a PopClip TypeScript/JS config file.
 */
export function parsePopClipHeader(sourceText) {
  const lines = sourceText.split(/\r?\n/);
  const startIndex = lines.findIndex((line) => /^\s*\/\/\s*#popclip\b/.test(line));
  if (startIndex === -1) {
    throw new Error("Missing `// #popclip` header comment in Config.ts.");
  }

  const yamlLines = [];
  for (let i = startIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!/^\s*\/\//.test(line)) {
      break;
    }
    yamlLines.push(line.replace(/^\s*\/\/\s?/, ""));
  }

  const parsed = yaml.load(yamlLines.join("\n"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Parsed `// #popclip` header must be a YAML mapping.");
  }
  return parsed;
}

function collectFilesRecursive(dirPath, rootPath = dirPath) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(fullPath, rootPath));
    } else if (entry.isFile()) {
      results.push({
        fullPath,
        relativePath: path.relative(rootPath, fullPath).replace(/\\/g, "/"),
        size: fs.statSync(fullPath).size,
      });
    }
  }
  return results;
}

function normalizeHeaderKey(header, ...candidates) {
  for (const key of candidates) {
    if (Object.prototype.hasOwnProperty.call(header, key)) {
      return header[key];
    }
  }
  return undefined;
}

/**
 * Validates `popclip-directory.yaml` and every `.popclipext` package under `source/`
 * against the official PopClip Extensions Directory submission requirements.
 */
export function validatePopClipDirectory(repoRoot = REPO_ROOT) {
  const errors = [];

  const manifestPath = path.join(repoRoot, "popclip-directory.yaml");
  if (!fs.existsSync(manifestPath)) {
    errors.push("Missing popclip-directory.yaml in repository root.");
    return { ok: false, errors, packages: [] };
  }

  const manifestRaw = fs.readFileSync(manifestPath, "utf8");
  const manifest = yaml.load(manifestRaw);
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    errors.push("popclip-directory.yaml must be a YAML mapping.");
    return { ok: false, errors, packages: [] };
  }

  if (!manifest.include) {
    errors.push("popclip-directory.yaml must define `include`.");
  }
  if (manifest.include === "source/*.popclipext") {
    if (!/include:\s*["']source\/\*\.popclipext["']/.test(manifestRaw)) {
      errors.push("Glob pattern in popclip-directory.yaml `include` must be quoted.");
    }
  }
  if (manifest.versionPrefix !== undefined && typeof manifest.versionPrefix !== "string") {
    errors.push("popclip-directory.yaml `versionPrefix` must be a string.");
  }

  const licensePath = path.join(repoRoot, "LICENSE");
  if (!fs.existsSync(licensePath)) {
    errors.push("Missing LICENSE file in repository root.");
  }

  const sourceDir = path.join(repoRoot, "source");
  if (!fs.existsSync(sourceDir)) {
    errors.push("Missing source/ directory.");
    return { ok: false, errors, packages: [] };
  }

  const packageDirs = fs
    .readdirSync(sourceDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.endsWith(".popclipext"))
    .map((entry) => path.join(sourceDir, entry.name));

  if (packageDirs.length === 0) {
    errors.push("No .popclipext packages found in source/.");
  }

  // Ensure no zipped .popclipextz artifacts exist anywhere in source/.
  for (const entry of fs.readdirSync(sourceDir)) {
    if (entry.endsWith(".popclipextz")) {
      errors.push(`Do not commit zipped .popclipextz archive: source/${entry}`);
    }
  }

  const validatedPackages = [];

  for (const pkgDir of packageDirs) {
    const pkgName = path.basename(pkgDir);
    const allFiles = collectFilesRecursive(pkgDir);

    if (allFiles.length > MAX_FILE_COUNT) {
      errors.push(`${pkgName}: file count ${allFiles.length} exceeds limit of ${MAX_FILE_COUNT}.`);
    }

    let totalBytes = 0;
    for (const file of allFiles) {
      totalBytes += file.size;
      if (file.size > MAX_SINGLE_FILE_BYTES) {
        errors.push(`${pkgName}/${file.relativePath}: size ${file.size} exceeds 1 MiB limit.`);
      }
    }
    if (totalBytes > MAX_TOTAL_BYTES) {
      errors.push(`${pkgName}: total size ${totalBytes} exceeds 2 MiB limit.`);
    }

    const configPath = path.join(pkgDir, "Config.ts");
    if (!fs.existsSync(configPath)) {
      errors.push(`${pkgName}: missing Config.ts.`);
      continue;
    }

    const configSource = fs.readFileSync(configPath, "utf8");
    let header;
    try {
      header = parsePopClipHeader(configSource);
    } catch (err) {
      errors.push(`${pkgName}: ${err.message}`);
      continue;
    }

    const name = normalizeHeaderKey(header, "name");
    const identifier = normalizeHeaderKey(header, "identifier");
    const description = normalizeHeaderKey(header, "description");
    const popclipVersion = normalizeHeaderKey(header, "popclipVersion", "popclip version");
    const keywords = normalizeHeaderKey(header, "keywords");
    const entitlements = normalizeHeaderKey(header, "entitlements");
    const app = normalizeHeaderKey(header, "app");

    if (typeof name !== "string" || name.trim().length === 0) {
      errors.push(`${pkgName}: Config.ts header missing required string field \`name\`.`);
    }
    if (typeof identifier !== "string" || !VALID_IDENTIFIER_RE.test(identifier) || DOUBLE_SEPARATOR_RE.test(identifier)) {
      errors.push(`${pkgName}: Config.ts header \`identifier\` is missing or invalid: ${String(identifier)}`);
    } else {
      for (const prefix of RESERVED_IDENTIFIER_PREFIXES) {
        if (identifier.startsWith(prefix)) {
          errors.push(`${pkgName}: identifier must not use reserved prefix ${prefix}`);
        }
      }
    }
    if (typeof description !== "string" || description.trim().length === 0) {
      errors.push(`${pkgName}: Config.ts header missing required string field \`description\`.`);
    }
    if (!Number.isInteger(popclipVersion) || popclipVersion < 4000) {
      errors.push(`${pkgName}: Config.ts header \`popclipVersion\` must be an integer build number (>= 4000).`);
    }
    if (keywords !== undefined && typeof keywords !== "string") {
      errors.push(`${pkgName}: \`keywords\` must be a single space-separated string, not an array.`);
    }
    if (app !== undefined) {
      if (!app || typeof app !== "object" || typeof app.name !== "string" || typeof app.link !== "string") {
        errors.push(`${pkgName}: \`app\` metadata must include string \`name\` and \`link\`.`);
      } else if (!app.link.startsWith("https://")) {
        errors.push(`${pkgName}: \`app.link\` must use https://.`);
      }
    }
    if (entitlements !== undefined && (!Array.isArray(entitlements) || entitlements.length > 0)) {
      errors.push(`${pkgName}: expected zero entitlements for offline local extension, got ${JSON.stringify(entitlements)}.`);
    }
    if (
      normalizeHeaderKey(header, "shellScript", "shell script", "shellScriptFile", "shell script file") !==
      undefined
    ) {
      errors.push(`${pkgName}: shellScript actions are not allowed in this extension.`);
    }
    if (/\b(?:shellScript|runShellScript|runShellScriptFile|runAppleScript)\b/.test(configSource)) {
      errors.push(`${pkgName}: Config.ts must not invoke shell or AppleScript execution APIs.`);
    }

    // Verify all .ts/.js files inside the package are readable, unminified source.
    for (const file of allFiles) {
      if (file.relativePath.endsWith(".ts") || file.relativePath.endsWith(".js")) {
        const content = fs.readFileSync(file.fullPath, "utf8");
        const lines = content.split(/\r?\n/);
        const maxLineLen = Math.max(...lines.map((line) => line.length));
        if (lines.length < 5 || maxLineLen > 600) {
          errors.push(
            `${pkgName}/${file.relativePath}: appears minified or unreadable (lines=${lines.length}, maxLineLen=${maxLineLen}).`,
          );
        }
        if (/\bXMLHttpRequest\b|\brequire\(\s*["']axios["']\s*\)|from\s+["']axios["']|\bfetch\s*\(/.test(content)) {
          errors.push(`${pkgName}/${file.relativePath}: must not reference network clients.`);
        }
      }
    }

    // Verify package Readme.md rules (no remote images, includes Changelog).
    const readmeFile = allFiles.find((file) => file.relativePath.toLowerCase() === "readme.md");
    if (!readmeFile) {
      errors.push(`${pkgName}: missing Readme.md.`);
    } else {
      const readmeText = fs.readFileSync(readmeFile.fullPath, "utf8");
      if (REMOTE_IMAGE_MD_RE.test(readmeText) || REMOTE_IMAGE_HTML_RE.test(readmeText)) {
        errors.push(`${pkgName}/${readmeFile.relativePath}: remote images are forbidden by PopClip Directory.`);
      }
      if (!/^##\s+Changelog\b/m.test(readmeText)) {
        errors.push(`${pkgName}/${readmeFile.relativePath}: missing \`## Changelog\` section.`);
      }
    }

    validatedPackages.push({
      name: pkgName,
      header,
      fileCount: allFiles.length,
      totalBytes,
    });
  }

  return {
    ok: errors.length === 0,
    errors,
    packages: validatedPackages,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = validatePopClipDirectory();
  if (!result.ok) {
    console.error("PopClip Directory validation FAILED:");
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  for (const pkg of result.packages) {
    console.log(
      `PASS ${pkg.name} (${pkg.header.identifier}, popclipVersion=${pkg.header.popclipVersion}, files=${pkg.fileCount}, bytes=${pkg.totalBytes})`,
    );
  }
}
