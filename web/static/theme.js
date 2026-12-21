// Runs before the page is drawn, so that the light theme does not flash dark first.
try {
  if (localStorage.getItem("theme") === "light") document.documentElement.classList.add("light");
} catch {}
