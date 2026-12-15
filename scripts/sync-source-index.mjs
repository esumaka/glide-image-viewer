import { cp, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseEnv(source) {
  const values = new Map();
  for (const line of source.split(/\r?\n/)) {
    const match = line.match(
      /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/,
    );
    if (!match) continue;
    const value = match[2];
    const quoted =
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")));
    values.set(match[1], quoted ? value.slice(1, -1) : value);
  }
  return values;
}

async function main() {
  const envPath = join(root, ".env");
  let envValues;
  try {
    envValues = parseEnv(await readFile(envPath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    throw new Error(
      `Missing ${envPath}. Set STASH_SOURCE_INDEX_DIR in this file.`,
    );
  }

  const sourceIndexPath =
    process.env.STASH_SOURCE_INDEX_DIR?.trim() ||
    envValues.get("STASH_SOURCE_INDEX_DIR");
  if (!sourceIndexPath?.trim()) {
    throw new Error(`Set STASH_SOURCE_INDEX_DIR in ${envPath} before syncing.`);
  }

  const sourceIndexDir = resolve(root, sourceIndexPath.trim());
  const sourceIndexStats = await stat(sourceIndexDir).catch(() => null);
  if (!sourceIndexStats?.isDirectory()) {
    throw new Error(`Source index directory does not exist: ${sourceIndexDir}`);
  }

  const distDir = join(root, "dist");
  const distStats = await stat(distDir).catch(() => null);
  if (!distStats?.isDirectory()) {
    throw new Error(`Build output directory does not exist: ${distDir}`);
  }
  const distEntries = await readdir(distDir);
  if (distEntries.length === 0)
    throw new Error(`Build output directory is empty: ${distDir}`);

  const packageJson = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  );
  const pluginDir = join(sourceIndexDir, "plugins", packageJson.name);
  await rm(pluginDir, { force: true, recursive: true });
  await mkdir(pluginDir, { recursive: true });
  for (const entry of distEntries) {
    await cp(join(distDir, entry), join(pluginDir, entry), {
      force: true,
      recursive: true,
    });
  }

  console.log(
    `Copied ${distEntries.length} build output entries to ${pluginDir}`,
  );
}

await main();
