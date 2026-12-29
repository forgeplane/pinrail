// What a screenshot changes in the page while it is taken. Each function
// runs in the page, by itself: the debugger calls it on the element
// pictured, and `scripting.executeScript` calls it in the extension's own
// world, where the element is kept as `pinrailPictured` meanwhile.

type Scope = { pinrailPictured?: Element };

/** How long a screenshot waits for the images of its element, in milliseconds. */
export const IMAGES_WITHIN = 3_000;

/**
 * Brings the element into view for its picture: centred when it fits on the
 * screen, or with its top at the top of the screen when it is taller. Then
 * waits a while for its images to load and decode, the lazy ones
 * too, and answers how many are still loading.
 */
export async function frameElement(this: unknown, within: number, margin: number): Promise<number> {
  const pictured = this instanceof Element ? this : (globalThis as Scope).pinrailPictured!;
  const fits = pictured.getBoundingClientRect().height <= innerHeight - margin;
  pictured.scrollIntoView({ block: fits ? "center" : "start", inline: "nearest", behavior: "instant" });
  const images = [pictured, ...pictured.querySelectorAll("img")].filter((e) => e instanceof HTMLImageElement);
  for (const image of images) if (image.loading === "lazy" && !image.complete) image.loading = "eager";
  const loaded = (image: HTMLImageElement) =>
    (image.complete
      ? Promise.resolve()
      : new Promise<unknown>((done) => {
          image.addEventListener("load", done, { once: true });
          image.addEventListener("error", done, { once: true });
        })
    ).then(() => image.decode().catch(() => {}));
  await Promise.race([Promise.all(images.map(loaded)), new Promise((done) => setTimeout(done, within))]);
  await new Promise((done) => {
    requestAnimationFrame(() => requestAnimationFrame(done));
    setTimeout(done, 100);
  });
  return images.filter((image) => !image.complete).length;
}

/** Hides the fixed and sticky elements outside the one pictured, such as a
 *  page's header, which would cover it, or show again in each slice of a
 *  tall picture. */
export function hideFixed(this: unknown) {
  const pictured = this instanceof Element ? this : (globalThis as Scope).pinrailPictured;
  for (const element of document.querySelectorAll<HTMLElement>("body *")) {
    if (element.hasAttribute("data-pinrail-hidden")) continue;
    if (pictured && (pictured.contains(element) || element.contains(pictured))) continue;
    const { position } = getComputedStyle(element);
    if (position !== "fixed" && position !== "sticky") continue;
    element.setAttribute("data-pinrail-hidden", element.style.getPropertyValue("visibility"));
    element.style.setProperty("visibility", "hidden", "important");
  }
}

export function showFixed() {
  for (const element of document.querySelectorAll<HTMLElement>("[data-pinrail-hidden]")) {
    element.style.setProperty("visibility", element.getAttribute("data-pinrail-hidden"));
    element.removeAttribute("data-pinrail-hidden");
  }
}
