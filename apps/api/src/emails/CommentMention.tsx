import { Html, Head, Body, Container, Section, Heading, Text, Button, Hr } from "@react-email/components";

type Props = {
  commenterName: string;
  commentExcerpt: string;
  taskTitle: string;
  taskUrl: string;
};

export function CommentMentionEmail({ commenterName, commentExcerpt, taskTitle, taskUrl }: Props) {
  return (
    <Html>
      <Head />
      <Body style={{ backgroundColor: "#0F0F0F", fontFamily: "Inter, sans-serif", color: "#F2F2F0" }}>
        <Container style={{ maxWidth: "560px", margin: "0 auto", padding: "40px 20px" }}>
          <Heading style={{ fontSize: "20px", marginBottom: "16px" }}>You were mentioned</Heading>
          <Text style={{ fontSize: "14px", color: "#888884", marginBottom: "8px" }}>
            {commenterName} mentioned you on <strong style={{ color: "#F2F2F0" }}>{taskTitle}</strong>:
          </Text>
          <Section style={{ backgroundColor: "#1A1A1A", borderRadius: "8px", padding: "16px", marginBottom: "24px", border: "1px solid #2E2E2E" }}>
            <Text style={{ fontSize: "14px", color: "#F2F2F0", fontStyle: "italic" }}>
              &ldquo;{commentExcerpt}&rdquo;
            </Text>
          </Section>
          <Button href={taskUrl} style={{ backgroundColor: "#7C6FF7", color: "#fff", borderRadius: "6px", padding: "10px 20px", fontSize: "14px", textDecoration: "none" }}>
            View comment
          </Button>
          <Hr style={{ borderColor: "#2E2E2E", margin: "32px 0" }} />
          <Text style={{ fontSize: "12px", color: "#888884" }}>TellZM — Projects that think like you do.</Text>
        </Container>
      </Body>
    </Html>
  );
}

export default CommentMentionEmail;
