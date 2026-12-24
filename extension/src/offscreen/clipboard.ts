document.addEventListener("copy", (event) => {
  event.preventDefault();
  event.clipboardData?.setData("text/plain", " ");
});
const commands: { execCommand: (name: string) => boolean } = document;
commands.execCommand("copy");
