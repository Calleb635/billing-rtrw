package com.alijaya.customer.ui.login

import android.os.Looper
import android.widget.Button
import android.widget.EditText
import android.widget.RadioButton
import com.alijaya.customer.CustomerApplication
import com.alijaya.customer.R
import com.alijaya.customer.data.pref.SessionManager
import com.alijaya.customer.ui.server.ServerConfigActivity
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PortalLoginTest {
    @Test fun switchFromStaffToCustomer() {
        val server = MockWebServer()
        server.start()
        try {
            val session = CustomerApplication.sessionManager
            for (otp in listOf(false, true)) {
                session.saveConfig(server.url("/").toString(), SessionManager.PORTAL_ADMIN)
                session.saveAuthToken("previous-session")
                val config = Robolectric.buildActivity(ServerConfigActivity::class.java).setup().get()
                config.findViewById<RadioButton>(R.id.rb_customer).performClick()
                config.findViewById<Button>(R.id.btn_save).performClick()
                val intent = shadowOf(config).nextStartedActivity
                assertEquals(LoginActivity::class.java.name, intent.component?.className)
                assertFalse(session.isLoggedIn())
                server.enqueue(MockResponse().setBody("""{"success":true,"data":{"loginOtpEnabled":$otp}}"""))
                val login = Robolectric.buildActivity(LoginActivity::class.java, intent).setup().get()
                assertNull(login.findViewById<EditText>(R.id.et_password))
                val button = login.findViewById<Button>(R.id.btn_login)
                for (attempt in 1..200) {
                    shadowOf(Looper.getMainLooper()).idle()
                    if (button.isEnabled) break
                    Thread.sleep(20)
                }
                assertEquals(if (otp) "Kirim OTP" else "Masuk", button.text.toString())
            }
            session.saveConfig(server.url("/").toString(), SessionManager.PORTAL_TECH)
            val staff = Robolectric.buildActivity(LoginActivity::class.java).setup().get()
            assertNotNull(staff.findViewById<EditText>(R.id.et_password))
        } finally {
            server.shutdown()
        }
    }
}
