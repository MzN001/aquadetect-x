/**
 * Hands the browser a file to save under `name`.
 *
 * The link is put in the page first because Firefox ignores a click on one that is not, and the
 * address is released late because Safari reads the file after the click has returned.
 */
export function saveFile(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
