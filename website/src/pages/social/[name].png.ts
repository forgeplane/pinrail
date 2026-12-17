import type { APIRoute } from "astro";
import { cards, type Card } from "../../components/social/cards";
import { renderCard } from "../../components/social/render";

export function getStaticPaths() {
  return Object.entries(cards).map(([name, card]) => ({ params: { name }, props: { card } }));
}

export const GET: APIRoute = async ({ props }) =>
  new Response(await renderCard(props.card as Card), { headers: { "Content-Type": "image/png" } });
