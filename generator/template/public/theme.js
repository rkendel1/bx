// Applies the saved theme before the first paint (the same key as @stack-ui/core/theme). A file: the policy allows no inline script.
try { var t = localStorage.getItem("stack-ui.theme"); if (t === "light" || t === "dark") document.documentElement.setAttribute("data-stack-theme", t); } catch (e) {}
