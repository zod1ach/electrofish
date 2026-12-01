/** Types for build-i-want-to.mjs, for the frontend test that imports it. */

export interface ManualCatalogue {
  groups: readonly string[];
  tasks: readonly {
    id: string;
    want: string;
    group: string;
    keywords: readonly string[];
    mode: string;
    summary: string;
    outcome: string;
    manual: string;
    steps: readonly { text: string; advanced?: boolean }[];
  }[];
}

export const START: string;
export const END: string;
export function renderIWantTo(catalogue: ManualCatalogue): string;
export function currentBlock(html: string): string | null;
export function replaceBlock(html: string, block: string): string;
