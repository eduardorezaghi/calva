import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ReplConnectSequence } from './connectSequence';

export interface SavedJackInProfile {
  projectType: string;
  sequenceName: string;
  leinProfiles?: string[];
  leinAlias?: string | null;
  cljAliases?: string[];
  updatedAt: string;
}

export function defaultProfileStorePath(): string {
  return path.join(os.homedir(), '.cache', 'calva-auto-repl', 'projects.json');
}

export function loadProjectJackInProfile(
  projectRootFsPath: string | undefined,
  storeFilePath: string = defaultProfileStorePath()
): SavedJackInProfile | null {
  if (!projectRootFsPath) {
    return null;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(storeFilePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    return (parsed[path.resolve(projectRootFsPath)] as SavedJackInProfile) ?? null;
  } catch {
    return null;
  }
}

function parseList(raw: string | string[] | undefined): string[] {
  const joined = Array.isArray(raw) ? raw.join(',') : String(raw ?? '');
  return joined
    .split(',')
    .map((x) => x.trim().replace(/^:/, ''))
    .filter(Boolean);
}

/**
 * Persists manually chosen Leiningen profiles / deps.edn aliases per project root so
 * auto-jack-in helpers (such as calva-auto-repl) can retain the last selected profiles
 * while manual `calva.jackIn` continues prompting every time.
 */
export function saveProjectJackInProfile(
  projectRootFsPath: string | undefined,
  connectSequence: Pick<ReplConnectSequence, 'name' | 'afterCLJReplJackInCode'> & {
    projectType: string;
  },
  substitutions: Record<string, string | string[]>,
  storeFilePath: string = defaultProfileStorePath()
): void {
  if (
    !projectRootFsPath ||
    !connectSequence ||
    connectSequence.name === 'Auto REPL' ||
    connectSequence.afterCLJReplJackInCode
  ) {
    return;
  }
  const hasLein = Object.prototype.hasOwnProperty.call(substitutions, 'LEIN-PROFILES');
  const hasClj = Object.prototype.hasOwnProperty.call(substitutions, 'CLI-ALIASES');
  if (!hasLein && !hasClj) {
    return;
  }
  try {
    fs.mkdirSync(path.dirname(storeFilePath), { recursive: true });
    let db: Record<string, SavedJackInProfile> = {};
    try {
      const parsed = JSON.parse(fs.readFileSync(storeFilePath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        db = parsed;
      }
    } catch {
      // Fresh store file or invalid JSON; overwrite cleanly.
    }
    const key = path.resolve(projectRootFsPath);
    const record: SavedJackInProfile = {
      ...(db[key] ?? {}),
      projectType: connectSequence.projectType,
      sequenceName: connectSequence.name,
      updatedAt: new Date().toISOString(),
    };
    if (hasLein) {
      record.leinProfiles = parseList(substitutions['LEIN-PROFILES']);
      const rawAlias = substitutions['LEIN-LAUNCH-ALIAS'];
      record.leinAlias = typeof rawAlias === 'string' && rawAlias.length > 0 ? rawAlias : null;
    }
    if (hasClj) {
      record.cljAliases = parseList(substitutions['CLI-ALIASES']);
    }
    db[key] = record;
    fs.writeFileSync(storeFilePath, JSON.stringify(db, null, 2) + '\n', 'utf8');
  } catch (err) {
    console.warn('Failed to persist Jack-in profile selection:', err);
  }
}
