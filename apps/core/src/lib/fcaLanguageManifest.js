/**
 * Approved FCA language stems, owned by the jobs package because the report writer is what
 * consumes them. The admin report settings screen reads the same module to show and edit a
 * domain's override, so there is only ever one manifest to keep current.
 */
export {
    FCA_LANGUAGE_MANIFEST,
    FCA_LANGUAGE_MANIFEST_VERSION,
    FCA_LANGUAGE_MANIFEST_MAX_STEMS_PER_SECTION,
    FCA_LANGUAGE_MANIFEST_MAX_STEM_CHARS,
    FCA_LANGUAGE_MANIFEST_MAX_TAG_CHARS,
    normalizeFcaLanguageManifestOverride,
    resolveFcaLanguageManifest,
} from '@practice-manager/jobs/fcaLanguageManifest'
