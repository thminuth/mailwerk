const { EmailStorage } = require('../src/controllers/email-storage');

test('EmailStorage.getEmailsByMailbox is defined', () => {
  const storage = new EmailStorage();
  expect(typeof storage.getEmailsByMailbox).toBe('function');
});
