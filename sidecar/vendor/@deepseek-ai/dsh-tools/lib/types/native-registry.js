import { ToolEntries } from './entries.js';
/**
 * Registry whose entries are its registrations plus the entries of the
 * registries it includes. Each entry is a model-callable tool; as a root, it
 * offers every registration its scope sees.
 */
export class NativeToolRegistry {
    entries;
    /** @param label - registry name used in duplicate and cycle diagnostics. */
    constructor(label = 'a native tool registry') {
        this.entries = new ToolEntries(label);
    }
    register(tool) {
        return this.entries.register(tool);
    }
    include(registry) {
        return this.entries.include(registry);
    }
    get(name, scope) {
        return this.entries.get(name, scope);
    }
    getAll(scope) {
        return this.entries.getAll(scope);
    }
}
//# sourceMappingURL=native-registry.js.map