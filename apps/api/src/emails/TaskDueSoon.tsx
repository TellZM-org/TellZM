import { Html, Head, Body, Container, Section, Heading, Text, Button, Hr } from "@react-email/components";

type Props = {
  taskTitle: string;
  projectName: string;
  daysRemaining: number;
  taskUrl: string;
};

export function TaskDueSoonEmail({ taskTitle, projectName, daysRemaining, taskUrl }: Props) {
  const urgencyLabel = daysRemaining <= 1 ? "tomorrow" : `in ${daysRemaining} days`;

  return (
    <Html>
      <Head />
      <Body style={{ backgroundColor: "#0F0F0F", fontFamily: "Inter, sans-serif", color: "#F2F2F0" }}>
        <Container style={{ maxWidth: "560px", margin: "0 auto", padding: "40px 20px" }}>
          <Heading style={{ fontSize: "20px", marginBottom: "16px" }}>Task due {urgencyLabel}</Heading>
          <Text style={{ fontSize: "14px", color: "#888884", marginBottom: "8px" }}>
            A task assigned to you is due {urgencyLabel}:
          </Text>
          <Section style={{ backgroundColor: "#1A1A1A", borderRadius: "8px", padding: "16px", marginBottom: "24px", border: "1px solid #2E2E2E" }}>
            <Text style={{ fontSize: "16px", fontWeight: 600, marginBottom: "4px" }}>{taskTitle}</Text>
            <Text style={{ fontSize: "12px", color: "#888884" }}>in {projectName}</Text>
          </Section>
          <Button href={taskUrl} style={{ backgroundColor: "#7C6FF7", color: "#fff", borderRadius: "6px", padding: "10px 20px", fontSize: "14px", textDecoration: "none" }}>
            View task
          </Button>
          <Hr style={{ borderColor: "#2E2E2E", margin: "32px 0" }} />
          <Text style={{ fontSize: "12px", color: "#888884" }}>TellZM — Projects that think like you do.</Text>
        </Container>
      </Body>
    </Html>
  );
}

export default TaskDueSoonEmail;
