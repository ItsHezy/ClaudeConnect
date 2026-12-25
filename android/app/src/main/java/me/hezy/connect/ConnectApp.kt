package me.hezy.connect

import android.app.Application
import android.content.Context

class ConnectApp : Application() {
    lateinit var repo: Repo
        private set

    override fun onCreate() {
        super.onCreate()
        repo = Repo(this)
        Notifications.createChannels(this)
    }
}

val Context.repo get() = (applicationContext as ConnectApp).repo
