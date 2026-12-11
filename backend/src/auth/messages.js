export function createTestMessageAdapter() {
  const messages = [];
  const push = message => {
    if (messages.length === 1000) messages.shift();
    messages.push({ ...message });
  };
  return {
    acceptsEmail: email => email.split('@')[1]?.endsWith('.test'),
    async sendVerification(message) {
      push(message);
    },
    async sendPasswordReset(message) {
      push(message);
    },
    async sendInvitation(message) {
      push(message);
    },
    takeMessages: () => messages.splice(0),
  };
}
