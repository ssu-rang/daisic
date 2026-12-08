document.documentElement.dataset.theme =
  localStorage.getItem("daisic.theme") ??
  (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
