import { createSignal } from "solid-js";

// Keep the stored preference in sync with the early script in index.html.
const storageKey = "festival:high-contrast";
const theme = "high-contrast";

export function ThemeToggle() {
	const [enabled, setEnabled] = createSignal(
		globalThis.document?.documentElement?.classList.contains(theme) ?? false,
	);

	function toggle() {
		const next = !enabled();
		document.documentElement.classList.toggle(theme, next);
		setEnabled(next);
		try {
			if (next) window.localStorage.setItem(storageKey, theme);
			else window.localStorage.removeItem(storageKey);
		} catch {
			// Keep the current selection even if it cannot be saved.
		}
	}

	return (
		<button
			type="button"
			class="theme-toggle"
			role="switch"
			aria-label="High contrast"
			aria-checked={enabled()}
			title="High contrast"
			onClick={toggle}
		>
			<span class="theme-toggle-label" aria-hidden="true">
				Light
				<br />
				theme
			</span>
			<span class="theme-toggle-track" aria-hidden="true">
				<span class="theme-toggle-thumb">
					<span class="material-symbols-outlined">
						{enabled() ? "dark_mode" : "light_mode"}
					</span>
				</span>
			</span>
			<span class="theme-toggle-label" aria-hidden="true">
				High
				<br />
				contrast
			</span>
		</button>
	);
}
