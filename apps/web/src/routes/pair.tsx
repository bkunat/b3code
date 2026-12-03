import { createFileRoute, notFound } from "@tanstack/react-router";

export const Route = createFileRoute("/pair")({
  beforeLoad: () => {
    throw notFound();
  },
});
