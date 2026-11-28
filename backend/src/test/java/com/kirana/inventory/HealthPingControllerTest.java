package com.kirana.inventory;

import com.kirana.inventory.controller.HealthPingController;
import com.kirana.inventory.security.JwtAuthenticationFilter;
import com.kirana.inventory.security.JwtTokenProvider;
import com.kirana.inventory.security.SecurityConfig;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(
        controllers = HealthPingController.class,
        properties = "app.jwt.secret=test-only-secret-key-for-jwt-signing"
)
@Import({SecurityConfig.class, JwtAuthenticationFilter.class, JwtTokenProvider.class})
class HealthPingControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @Test
    void pingIsAvailableWithoutAuthentication() throws Exception {
        mockMvc.perform(get("/ping"))
                .andExpect(status().isOk())
                .andExpect(content().contentType(MediaType.APPLICATION_JSON))
                .andExpect(content().json("{\"status\":\"ok\"}"));
    }

    @Test
    void protectedApiStillRejectsUnauthenticatedRequests() throws Exception {
        mockMvc.perform(get("/api/products"))
                .andExpect(status().isForbidden());
    }
}
