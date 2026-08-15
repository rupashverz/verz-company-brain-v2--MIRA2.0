export const metadata = {
  // MIRA-Web is the web-facing agent, the sibling of MIRA in Lark. Same
  // assistant, same data, same permissions — a different door. Naming the
  // surfaces separately matters now that there will be more of them (TIRA and
  // beyond): "the web UI" is not a name you can grant someone access to.
  title: "MIRA-Web — Verz Company Brain",
  description: "MIRA-Web: the web agent for the Verz Company Brain. MIRA answers in Lark; MIRA-Web answers here.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", margin: 0, background: "#f7f7f8" }}>
        {children}
      </body>
    </html>
  );
}
