import { Html, Head, Body, Container, Section, Heading, Text, Button, Hr } from "@react-email/components";

type Props = {
  heading: string;
  headingAr?: string;
  reason: string;
  reasonAr?: string;
  instanceName: string;
  currentStage?: string;
  statusPageUrl: string;
  language?: "en" | "ar";
};

export function ProcessNotificationEmail({
  heading, headingAr, reason, reasonAr, instanceName, currentStage, statusPageUrl, language = "en",
}: Props) {
  const isAr = language === "ar";
  const h = isAr && headingAr ? headingAr : heading;
  const r = isAr && reasonAr ? reasonAr : reason;
  const dir = isAr ? "rtl" : "ltr";

  return (
    <Html dir={dir} lang={language}>
      <Head />
      <Body style={{ backgroundColor: "#0F0F0F", fontFamily: "Inter, sans-serif", color: "#F2F2F0" }}>
        <Container style={{ maxWidth: "560px", margin: "0 auto", padding: "40px 20px" }}>
          <Heading style={{ fontSize: "20px", marginBottom: "16px", textAlign: isAr ? "right" : "left" }}>
            {h}
          </Heading>
          <Section style={{ backgroundColor: "#1A1A1A", borderRadius: "8px", padding: "16px", marginBottom: "16px", border: "1px solid #2E2E2E" }}>
            <Text style={{ fontSize: "16px", fontWeight: 600, marginBottom: "4px" }}>{instanceName}</Text>
            {currentStage && (
              <Text style={{ fontSize: "12px", color: "#888884" }}>
                {isAr ? "المرحلة الحالية:" : "Current stage:"} {currentStage}
              </Text>
            )}
          </Section>
          <Text style={{ fontSize: "14px", color: "#888884", marginBottom: "24px", lineHeight: "1.5" }}>
            {r}
          </Text>
          <Button href={statusPageUrl} style={{ backgroundColor: "#7C6FF7", color: "#fff", borderRadius: "6px", padding: "10px 20px", fontSize: "14px", textDecoration: "none" }}>
            {isAr ? "عرض الحالة" : "View status"}
          </Button>
          <Hr style={{ borderColor: "#2E2E2E", margin: "32px 0" }} />
          <Text style={{ fontSize: "12px", color: "#888884" }}>TellZM — Projects that think like you do.</Text>
        </Container>
      </Body>
    </Html>
  );
}

export default ProcessNotificationEmail;
