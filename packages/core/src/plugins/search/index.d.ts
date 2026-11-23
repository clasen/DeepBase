import type {
    DeepBase,
    DeepBasePathSegment,
    DeepBasePlugin,
    DeepBasePluginContext,
    DeepBasePluginNext,
    DeepBasePluginNextSync,
} from 'deepbase';

export interface SearchIndexOptions {
    path: DeepBasePathSegment[];
    fields?: Array<string | string[]>;
    tags?: Array<string | string[]>;
}

export interface SearchPluginOptions {
    indexes: Record<string, SearchIndexOptions>;
}

export interface SearchQueryOptions {
    limit?: number;
    prefix?: boolean;
    tags?: Record<string, string | string[]>;
}

export interface SearchHit {
    key: string;
    path: string[];
    score: number;
}

export class SearchPlugin implements DeepBasePlugin {
    constructor(options: SearchPluginOptions);
    readonly name: 'search';
    setup(db: DeepBase): void;
    dispose(): void;
    execute(context: DeepBasePluginContext, next: DeepBasePluginNext): Promise<any>;
    executeSync(context: DeepBasePluginContext, next: DeepBasePluginNextSync): any;
    query(index: string, text: string, options?: SearchQueryOptions): Promise<SearchHit[]>;
    rebuild(index?: string): Promise<void>;
}

export function tokenize(text: string): string[];
export function fullTextSearch(options: SearchPluginOptions): SearchPlugin;
export default fullTextSearch;
