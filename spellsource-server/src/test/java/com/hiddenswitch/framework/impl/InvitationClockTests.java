package com.hiddenswitch.framework.impl;

import io.vertx.core.Handler;
import io.vertx.core.Vertx;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import java.util.concurrent.atomic.AtomicInteger;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class InvitationClockTests {
    @Test void actionRenewsAnHourAndRejectsAlreadyDispatchedOldTimers() {
        Vertx loop = mock(Vertx.class);
        var expirations = new AtomicInteger();
        ArgumentCaptor<Handler<Long>> timers = ArgumentCaptor.captor();
        when(loop.setTimer(eq(3600000L), timers.capture())).thenReturn(1L,2L,3L);
        var monitor = new ActivityMonitor(loop,ServerGameContext.INVITATION_IDLE_MS, ignored -> expirations.incrementAndGet());
        monitor.activity();
        monitor.activity();
        verify(loop).cancelTimer(1L);
        timers.getAllValues().get(0).handle(1L);
        assertEquals(0, expirations.get());
        timers.getValue().handle(2L);
        assertEquals(1, expirations.get());
        monitor.activity();
        monitor.cancel();
        timers.getValue().handle(3L);
        assertEquals(1, expirations.get());
    }
}
