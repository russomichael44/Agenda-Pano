package com.agendaequipe.app;

import android.app.job.JobParameters;
import android.app.job.JobService;
import android.util.Log;

/** Travail périodique de BackgroundSync : lecture de la base sur un fil à part. */
public class SyncJobService extends JobService {

    @Override
    public boolean onStartJob(final JobParameters params) {
        final android.content.Context c = getApplicationContext();
        new Thread(() -> {
            try {
                BackgroundSync.run(c, true);
                // relance la connexion en direct si Android l'a arrêtée (refusé sans exemption : sans effet)
                if (BackgroundSync.configured(c)) LiveSyncService.start(c, false);
            } catch (Throwable t) {
                Log.w(BackgroundSync.TAG, "échec du travail périodique", t);
            } finally {
                jobFinished(params, false);
            }
        }, "agenda-fond").start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return true;
    }
}
