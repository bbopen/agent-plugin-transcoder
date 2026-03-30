#!/usr/bin/env node

import path from "node:path";

import { transcodePlugin } from "./transcode.js";

interface CliArguments {
  source: string;
  output: string;
  marketplaceName: string;
  marketplaceDisplayName: string;
  pluginName?: string;
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  const args = parseArgs(argv);
  const message = transcodePlugin({
    sourceRoot: path.resolve(args.source),
    outputRoot: path.resolve(args.output),
    marketplaceName: args.marketplaceName,
    marketplaceDisplayName: args.marketplaceDisplayName,
    ...(args.pluginName === undefined ? {} : { pluginName: args.pluginName })
  });
  process.stdout.write(`${message}\n`);
  return 0;
}

function parseArgs(argv: readonly string[]): CliArguments {
  const defaults = {
    marketplaceName: "local-transcoded",
    marketplaceDisplayName: "Local Transcoded Plugins"
  };

  const parsed: Partial<CliArguments> = {};

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const next = argv[index + 1];

    switch (token) {
      case "--source":
        parsed.source = requiredValue(token, next);
        index += 1;
        break;
      case "--output":
        parsed.output = requiredValue(token, next);
        index += 1;
        break;
      case "--marketplace-name":
        parsed.marketplaceName = requiredValue(token, next);
        index += 1;
        break;
      case "--marketplace-display-name":
        parsed.marketplaceDisplayName = requiredValue(token, next);
        index += 1;
        break;
      case "--plugin":
        parsed.pluginName = requiredValue(token, next);
        index += 1;
        break;
      case "--help":
      case "-h":
        printHelp();
        process.exit(0);
      default:
        throw new Error(`Unknown argument: ${token}`);
    }
  }

  if (parsed.source === undefined) {
    throw new Error("Missing required argument: --source");
  }
  if (parsed.output === undefined) {
    throw new Error("Missing required argument: --output");
  }

  return {
    source: parsed.source,
    output: parsed.output,
    marketplaceName: parsed.marketplaceName ?? defaults.marketplaceName,
    marketplaceDisplayName: parsed.marketplaceDisplayName ?? defaults.marketplaceDisplayName
  };
}

function requiredValue(flag: string, value: string | undefined): string {
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`Missing value for ${flag}`);
  }
  return value;
}

function printHelp(): void {
  process.stdout.write(
    [
      "agent-plugin-transcoder",
      "",
      "Usage:",
      "  npx tsx src/cli.ts --source /path/to/plugin --output /path/to/build",
      "",
      "Options:",
      "  --source <path>                    Path to the source plugin repository",
      "  --output <path>                    Directory where generated packages will be written",
      '  --marketplace-name <name>         Marketplace identifier (default: "local-transcoded")',
      '  --marketplace-display-name <name> Marketplace display name (default: "Local Transcoded Plugins")',
      "  --plugin <name>                    Plugin name when the source path contains multiple plugins",
      "  -h, --help                         Show this help text",
      ""
    ].join("\n")
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    process.exitCode = main();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
