/**
 * Default FCA prompt text, owned by the jobs package because the worker is what sends it. The admin
 * screens and the FCA builder import the same module so no prompt text is copied into core.
 */
export {
    FCA_USER_PROMPT_TEMPLATE_DEFAULT,
    FCA_VOICE_PROMPT_DEFAULT,
} from '@practice-manager/jobs/fcaPromptDefaults'
