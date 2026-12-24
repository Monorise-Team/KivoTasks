import { ProductFavicon, productThemes } from "@monorise-team/ui";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "../globals.css";

/** Adresy pochodzą z ustawień serwera, więc strona nie może powstać raz, w czasie budowania obrazu (ADR-0125). */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.KIVOTASKS_API_URL ?? "https://kivo.monorise.studio"),
  title: "KivoTasks: zadania i projekty dla zespołów w przeglądarce",
  description:
    "KivoTasks to zadania i projekty Monorise w przeglądarce, wzorowane na Linear, z zespołami ze struktury firmy i logowaniem kontem Monorise.",
  alternates: { canonical: "/" },
};

export const viewport: Viewport = { themeColor: "#071826", colorScheme: "dark" };

export default function SiteLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pl" className="dark" data-theme={productThemes.kivotasks}>
      <head>
        <ProductFavicon product="kivotasks" />
      </head>
      <body className="min-h-dvh">{children}</body>
    </html>
  );
}
