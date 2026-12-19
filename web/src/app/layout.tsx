import type { Metadata } from "next";
import { Outfit } from "next/font/google";
import Script from "next/script";
import { AuthProvider } from "@/context/AuthContext";
import "./globals.css";

const outfit = Outfit({
  subsets: ["latin"],
  variable: "--font-outfit",
  weight: ["300", "400", "500", "600", "700"],
});

export const metadata: Metadata = {
  title: "PACT | Proactive Agent for Coordinated Tasks",
  description: "Autonomous cross-application workflow orchestrator with verified tool execution and human-in-the-loop safety controls.",
  icons: {
    icon: "/pact-logo.jpg",
    apple: "/pact-logo.jpg",
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning className={`${outfit.variable} h-full antialiased`}>
      <head>
        <Script
          id="pact-theme-init"
          strategy="beforeInteractive"
          dangerouslySetInnerHTML={{
            __html: `try {
              var theme = localStorage.getItem('pact_theme');
              if (theme === 'dark') {
                document.documentElement.classList.add('dark');
              } else {
                document.documentElement.classList.remove('dark');
              }
            } catch (e) {}`,
          }}
        />
      </head>
      <body
        suppressHydrationWarning
        className={`${outfit.className} min-h-full flex flex-col font-sans bg-[#f4f7fb] dark:bg-[#0c0d10] text-[#0f172a] dark:text-[#e2e8f0] transition-colors`}
      >
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
