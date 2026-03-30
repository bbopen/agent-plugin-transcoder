export interface PluginAuthor {
  name: string;
  email?: string;
  url?: string;
}

export interface ClaudePluginManifest {
  name: string;
  description?: string;
  version?: string;
  author?: PluginAuthor;
  homepage?: string;
  repository?: string;
  license?: string;
  keywords?: string[];
  category?: string;
}

export interface SourcePlugin {
  root: string;
  manifestPath: string;
  manifest: ClaudePluginManifest;
  rawManifest: Record<string, unknown>;
}

export interface TranscodeOptions {
  sourceRoot: string;
  outputRoot: string;
  marketplaceName: string;
  marketplaceDisplayName: string;
  pluginName?: string;
}
