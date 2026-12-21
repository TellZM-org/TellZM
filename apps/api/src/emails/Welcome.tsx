import { Html, Head, Body, Container, Heading, Text, Button, Hr } from "@react-email/components";

type Props = {
  /** The app's origin (APP_URL) — the link points at the workspace root. */
  appUrl: string;
  /** Support inbox when configured (SUPPORT_INBOX); no support line when absent. */
  supportEmail?: string | null;
  /** First name when known; the copy reads fine without it. */
  firstName?: string | null;
};

/**
 * Welcome (spec 078 T149, research R37) — sent once per new account on first
 * sign-in. Deliberately plain and short: one first thing to do, one link, the
 * support address. No plan- or feature-specific claims.
 */
export function WelcomeEmail({ appUrl, supportEmail, firstName }: Props) {
  const greeting = firstName ? `Hi ${firstName},` : "Hi there,";
  return (
    <Html>
      <Head />
      <Body style={{ backgroundColor: "#0F0F0F", fontFamily: "Inter, sans-serif", color: "#F2F2F0" }}>
        <Container style={{ maxWidth: "560px", margin: "0 auto", padding: "40px 20px" }}>
          <Heading style={{ fontSize: "20px", marginBottom: "16px" }}>Welcome to TellZM</Heading>
          <Text style={{ fontSize: "14px", color: "#888884", marginBottom: "8px" }}>
            {greeting} your account is ready. The quickest way to start is to create a workspace
            and add your first project.
          </Text>
          <Text style={{ fontSize: "14px", color: "#888884", marginBottom: "24px" }}>
            Everything else — inviting your team, exploring the guides — can wait until you need it.
          </Text>
          <Button href={appUrl} style={{ backgroundColor: "#7C6FF7", color: "#fff", borderRadius: "6px", padding: "10px 20px", fontSize: "14px", textDecoration: "none" }}>
            Open TellZM
          </Button>
          <Hr style={{ borderColor: "#2E2E2E", margin: "32px 0" }} />
          {supportEmail ? (
            <Text style={{ fontSize: "12px", color: "#888884" }}>
              Questions? Write to {supportEmail}.
            </Text>
          ) : null}
          <Text style={{ fontSize: "12px", color: "#888884" }}>TellZM — Projects that think like you do.</Text>
        </Container>
      </Body>
    </Html>
  );
}

export default WelcomeEmail;
