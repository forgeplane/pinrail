// Keep the original public image URL working for previously shared links.
import { cards } from "../components/social/cards";
import { renderCard } from "../components/social/render";

export const GET = async () =>
  new Response(await renderCard(cards.home), { headers: { "Content-Type": "image/png" } });
