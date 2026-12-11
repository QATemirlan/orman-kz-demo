export function createTestMessageAdapter() {
  const messages = [];
  return {
    acceptsEmail: email => email.split('@')[1]?.endsWith('.test'),
    async sendVerification(message) {
      if (messages.length === 1000) messages.shift();
      messages.push({ ...message });
    },
    takeMessages: () => messages.splice(0),
  };
}
