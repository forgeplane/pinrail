// The pictures of attached images, which hold memory until they are
// revoked.
import { act, useEffect, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render } from "../../testing/render";
import { MessageFileChips, useMessageFiles, type FileStore } from "./messageFiles";

const probe: { attach?: (files: File[]) => void; setStore?: (store: FileStore) => void } = {};

function Box({ first }: { first: FileStore }) {
  const [store, setStore] = useState(first);
  const { files, attach } = useMessageFiles(store, () => {});
  useEffect(() => {
    probe.attach = attach;
    probe.setStore = setStore;
  }, [attach]);
  return <MessageFileChips files={files} onRemove={() => {}} />;
}

const image = () => new File(["png"], "shot.png", { type: "image/png" });
const pending = (key: string): FileStore => ({ key, save: () => new Promise(() => {}) });

/** Attaches an image and answers its preview's address. */
async function attachImage() {
  const create = vi.spyOn(URL, "createObjectURL");
  await act(async () => probe.attach!([image()]));
  const url = create.mock.results[0].value as string;
  create.mockRestore();
  return url;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

test("the preview of a file that fails to upload is revoked", async () => {
  let fail!: (error: Error) => void;
  const store: FileStore = { key: "test:failing", save: () => new Promise((_, reject) => (fail = reject)) };
  await render(<Box first={store} />, { bare: true });
  const url = await attachImage();
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  await act(async () => fail(new Error("disk full")));
  expect(revoke).toHaveBeenCalledWith(url);
});

test("the previews of the last session's files are revoked when the session changes", async () => {
  await render(<Box first={pending("test:a")} />, { bare: true });
  const url = await attachImage();
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  await act(async () => probe.setStore!(pending("test:b")));
  expect(revoke).toHaveBeenCalledWith(url);
});

test("the previews are revoked when the message box goes away", async () => {
  const { unmount } = await render(<Box first={pending("test:a")} />, { bare: true });
  const url = await attachImage();
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  unmount();
  expect(revoke).toHaveBeenCalledWith(url);
});
