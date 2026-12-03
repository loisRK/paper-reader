// Validates the "Obsidian" settings: { vault, folder, summaryFolder }. Stored via library/settings.mjs.
import path from 'node:path';
import { resolveVault, relativeParts, vaultDir } from './write.mjs';

export const DEFAULT_FOLDER = 'Papers';
export const DEFAULT_SUMMARY_FOLDER = 'Summaries';
const blank = (v) => v === undefined || v === null || v === '';

/**
 * vault: existing directory (absolute). folder / summaryFolder: vault-relative (may not exist yet, must not leave the vault).
 * Other keys (e.g. an old `researchNote`) are ignored.
 */
export async function validateObsidianSettings({ vault, folder, summaryFolder } = {}) {
  const realVault = await resolveVault(vault);
  const folderParts = relativeParts(blank(folder) ? DEFAULT_FOLDER : folder, '논문 노트 폴더');
  await vaultDir(realVault, folderParts, { create: false });
  const summaryParts = relativeParts(blank(summaryFolder) ? DEFAULT_SUMMARY_FOLDER : summaryFolder, '요약 노트 폴더');
  await vaultDir(realVault, summaryParts, { create: false });
  return { vault: path.resolve(vault.trim()), folder: folderParts.join('/'), summaryFolder: summaryParts.join('/') };
}
