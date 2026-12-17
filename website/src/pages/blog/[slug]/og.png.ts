import type { APIRoute } from "astro";
import fs from "node:fs";
import path from "node:path";
import { allPosts, type Post } from "../../../components/blog/posts";
import { renderCard } from "../../../components/social/render";

export async function getStaticPaths() {
  return (await allPosts()).map((post) => ({ params: { slug: post.id }, props: { post } }));
}

export const GET: APIRoute = async ({ props }) => {
  const post = (props as { post: Post }).post;
  const file = path.resolve("src/content/blog", post.id, post.data.social);
  const screenshot = "data:image/png;base64," + fs.readFileSync(file, "base64");
  return new Response(await renderCard({ title: post.data.title, screenshot }), {
    headers: { "Content-Type": "image/png" },
  });
};
