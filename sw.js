/* Only here so that Android browsers can show notifications. No caching. */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const page = list.find((c) => c.url.startsWith(self.registration.scope));
      return page?.focus();
    }),
  );
});
