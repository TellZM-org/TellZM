import { Html, Head, Body, Container, Section, Heading, Text, Button, Hr } from "@react-email/components";

/**
 * Fallback layout for any notification type routed through the dispatcher
 * that has no bespoke email design. The dispatcher hands us the resolved
 * subject/body (already run through the workspace's message template), plus
 * an optional deep link — that's everything this needs.
 */
type Props = {
  heading: string;
  body?: string | undefined;
  /** Small grey line above the heading, e.g. the space name. */
  context?: string | undefined;
  actionUrl?: string | undefined;
  actionLabel?: string | undefined;
};

export function GenericNotificationEmail({ heading, body, context, actionUrl, actionLabel }: Props) {
  return (
    <Html>
      <Head />
      <Body style={{ backgroundColor: "#0F0F0F", fontFamily: "Inter, sans-serif", color: "#F2F2F0" }}>
        <Container style={{ maxWidth: "560px", margin: "0 auto", padding: "40px 20px" }}>
          {context ? (
            <Text style={{ fontSize: "12px", color: "#888884", marginBottom: "4px", textTransform: "uppercase", letterSpacing: "0.04em" }}>
              {context}
            </Text>
          ) : null}
          <Heading style={{ fontSize: "20px", marginBottom: "16px" }}>{heading}</Heading>
          {body ? (
            <Section style={{ backgroundColor: "#1A1A1A", borderRadius: "8px", padding: "16px", marginBottom: "24px", border: "1px solid #2E2E2E" }}>
              <Text style={{ fontSize: "14px", color: "#F2F2F0", whiteSpace: "pre-wrap" }}>{body}</Text>
            </Section>
          ) : null}
          {actionUrl ? (
            <Button href={actionUrl} style={{ backgroundColor: "#7C6FF7", color: "#fff", borderRadius: "6px", padding: "10px 20px", fontSize: "14px", textDecoration: "none" }}>
              {actionLabel ?? "Open in TellZM"}
            </Button>
          ) : null}
          <Hr style={{ borderColor: "#2E2E2E", margin: "32px 0" }} />
          <Text style={{ fontSize: "12px", color: "#888884" }}>TellZM — Projects that think like you do.</Text>
        </Container>
      </Body>
    </Html>
  );
}

export default GenericNotificationEmail;
