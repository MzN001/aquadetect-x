import { ArrowRight } from "lucide-react";
import { LinkButton } from "@/components/ui/Button";

export default function NotFound() {
  return (
    <section className="mx-auto flex min-h-svh max-w-[1680px] flex-col justify-center px-5 pt-(--nav-h) md:px-8">
      <p className="eyebrow">404</p>
      <h1 className="title mt-5 max-w-[14ch]">This page is not part of the network.</h1>
      <p className="mt-5 max-w-[44ch] text-lg leading-relaxed text-fg-2">
        The address does not match any view in AquaDetect X.
      </p>
      <div className="mt-9">
        <LinkButton href="/">
          Back to the overview
          <ArrowRight className="size-4" aria-hidden />
        </LinkButton>
      </div>
    </section>
  );
}
