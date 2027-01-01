// fixture-dodge — 合成 .mychat-game 入口（mount(container, api)）。
export function mount(container, api) {
  const button = document.createElement("button");
  button.textContent = "dodge";
  let score = 0;
  button.addEventListener("click", () => {
    score += 1;
    api.recordScore(score);
    api.saveState({ score });
  });
  container.appendChild(button);
  return () => {
    button.remove();
  };
}
