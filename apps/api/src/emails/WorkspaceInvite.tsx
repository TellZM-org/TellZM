import { Html, Head, Body, Container, Heading, Text, Button, Hr } from "@react-email/components";

type Props = {
  inviterName: string;
  workspaceName: string;
  /** The tokened invite link: `${APP_URL}/invite/<token>` (spec 078 T143).
   *  Built by the route that enqueued the email; the token exists ONLY here. */
  joinUrl: string;
};

export function WorkspaceInviteEmail({ inviterName, workspaceName, joinUrl }: Props) {
  return (
    <Html>
      <Head />
      <Body style={{ backgroundColor: "#0F0F0F", fontFamily: "Inter, sans-serif", color: "#F2F2F0" }}>
        <Container style={{ maxWidth: "560px", margin: "0 auto", padding: "40px 20px" }}>
          <Heading style={{ fontSize: "20px", marginBottom: "16px" }}>You&apos;ve been invited</Heading>
          <Text style={{ fontSize: "14px", color: "#888884", marginBottom: "8px" }}>
            {inviterName} invited you to join <strong style={{ color: "#F2F2F0" }}>{workspaceName}</strong> on TellZM.
          </Text>
          <Text style={{ fontSize: "14px", color: "#888884", marginBottom: "24px" }}>
            Accept the invitation to start collaborating.
          </Text>
          <Button href={joinUrl} style={{ backgroundColor: "#7C6FF7", color: "#fff", borderRadius: "6px", padding: "10px 20px", fontSize: "14px", textDecoration: "none" }}>
            Join workspace
          </Button>
          <Hr style={{ borderColor: "#2E2E2E", margin: "32px 0" }} />
          <Text style={{ fontSize: "12px", color: "#888884" }}>TellZM — Projects that think like you do.</Text>
        </Container>
      </Body>
    </Html>
  );
}

export default WorkspaceInviteEmail;
