/** Severity 2 = error (RuleConfigSeverity.Error). */
export default {
	extends: ["@commitlint/config-conventional"],
	rules: {
		"header-max-length": [2, "always", 150] as const,
		"body-max-line-length": [2, "always", 200] as const
	}
};
