    res.status(401).json({ error: result.error || 'Authentication failed.' });
  });

  app.post('/api/auth/logout', requireAuth, (req: AuthenticatedRequest, res) => {
    if (!req.sessionId || !store.revokeSession(req.sessionId)) {
      res.status(503).json({
        ok: false,
        error: 'Logout could not be durably recorded. The session remains active; retry logout.',
      });
      return;
    }
    clearArchiveSessionCookie(res);
    res.json({ ok: true });
  });