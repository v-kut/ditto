export const SITE = {
	name: "ditto",
	title: "ditto",
	description: "Audio fingerprinting demo comparing STFT, CQT, and neural-network front ends.",
	url: "https://ditto.vkut.me",
	repo: "https://github.com/v-kut/ditto",
	course: "EE 342"
} as const;

export type FrontendId = "stft" | "cqt" | "nn";

export const TECHNIQUES: ReadonlyArray<{
	id: FrontendId;
	label: string;
	basis: string;
	featureLabel: string;
}> = [
	{
		id: "stft",
		label: "STFT",
		basis: "Linear-frequency FFT",
		featureLabel: "Peaks"
	},
	{
		id: "cqt",
		label: "CQT",
		basis: "Log-frequency Constant-Q",
		featureLabel: "Peaks"
	},
	{
		id: "nn",
		label: "NN",
		basis: "Neural spectral embedding",
		featureLabel: "Frames"
	}
];
