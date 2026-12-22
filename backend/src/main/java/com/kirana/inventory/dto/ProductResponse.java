package com.kirana.inventory.dto;

import com.fasterxml.jackson.annotation.JsonInclude;

import java.math.BigDecimal;

@JsonInclude(JsonInclude.Include.NON_NULL)
public record ProductResponse(
        Long id,
        String name,
        String brand,
        String category,
        String barcode,
        BigDecimal currentStock,
        BigDecimal minStockAlert,
        Boolean isLooseItem,
        BigDecimal purchasePrice,
        BigDecimal mrp
) {
}