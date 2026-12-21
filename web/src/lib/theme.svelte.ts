const root = document.documentElement;
const state = $state({ light: root.classList.contains("light") });

export const isLight = () => state.light;
export function toggleTheme() {
  state.light = root.classList.toggle("light");
  localStorage.setItem("theme", state.light ? "light" : "dark");
}
