;; AgentForge Reconcile Core (WebAssembly Text Format, i64 monetary arithmetic)
;; Deterministic integer-cent invoice vs. purchase-order matching kernel.
;; Uses exact caller-interned integer IDs (zero hashing, zero collision risk).
;;
;; Memory layout (8-byte aligned 32-byte records; caller enforces maxMemoryMb before grow):
;;   PO table:      offset = po_ptr,  count = po_count  (stride 32 bytes each)
;;     +0:  i32 po_id
;;     +4:  i32 vendor_id
;;     +8:  i64 amount_cents
;;     +16: i64 remaining_cents (initialized to amount_cents by kernel)
;;     +24: i32 po_date_day (-2147483648 if missing)
;;     +28: i32 pad
;;
;;   Invoice table: offset = inv_ptr, count = inv_count (stride 32 bytes each)
;;     +0:  i32 inv_id
;;     +4:  i32 vendor_id
;;     +8:  i32 po_id (-1 if missing)
;;     +12: i32 inv_key_id (exact interned invoice_number id)
;;     +16: i64 amount_cents
;;     +24: i32 inv_date_day (-2147483648 if missing)
;;     +28: i32 status_out
;;            0 = MATCHED (exact full PO)
;;            1 = VARIANCE_OK (within tolerance_cents)
;;            2 = SPLIT_PO (partial or closing split-PO invoice when allow_split_po == 1)
;;            3 = DUPLICATE (exact vendor_id + inv_key_id + amount_cents)
;;            4 = UNMATCHED (missing PO)
;;            5 = VARIANCE_FLAG (exceeds tolerance_cents)
;;            6 = DATE_OUT_OF_WINDOW (predates PO or exceeds date_window_days)
;;
;;   Summary output: offset = out_ptr (88 bytes, 8-byte aligned)
;;     +0:  i64 total_invoice_cents
;;     +8:  i64 matched_po_cents
;;     +16: i64 variance_cents
;;     +24: i64 matched_invoice_cents
;;     +32: i64 dup_invoice_cents
;;     +40: i64 unmatched_invoice_cents
;;     +48: i64 date_flag_invoice_cents
;;     +56: i32 cnt_exact
;;     +60: i32 cnt_var_ok
;;     +64: i32 cnt_var_flag
;;     +68: i32 cnt_split
;;     +72: i32 cnt_dup
;;     +76: i32 cnt_unmatched
;;     +80: i32 cnt_date_flag
;;     +84: i32 pad

(module
  (memory (export "memory") 4)

  ;; Returns total processed invoices (sum of all 7 status counts).
  (func (export "reconcile")
    (param $po_ptr i32)
    (param $po_count i32)
    (param $inv_ptr i32)
    (param $inv_count i32)
    (param $tol_cents i64)
    (param $date_window_days i32)
    (param $allow_split_po i32)
    (param $out_ptr i32)
    (result i32)

    (local $i i32)
    (local $j i32)
    (local $k i32)
    (local $po_addr i32)
    (local $inv_addr i32)
    (local $cmp_addr i32)
    (local $vendor_id i32)
    (local $po_id i32)
    (local $key_id i32)
    (local $inv_date i32)
    (local $po_date i32)
    (local $amt i64)
    (local $is_dup i32)
    (local $found_idx i32)
    (local $po_amt i64)
    (local $po_rem i64)
    (local $diff i64)
    (local $abs_diff i64)
    (local $day_delta i32)

    (local $tot_inv_cents i64)
    (local $tot_po_cents i64)
    (local $tot_var_cents i64)
    (local $matched_inv_cents i64)
    (local $dup_inv_cents i64)
    (local $unmatched_inv_cents i64)
    (local $date_flag_inv_cents i64)

    (local $cnt_exact i32)
    (local $cnt_var_ok i32)
    (local $cnt_var_flag i32)
    (local $cnt_split i32)
    (local $cnt_dup i32)
    (local $cnt_unmatched i32)
    (local $cnt_date_flag i32)

    ;; 1. Initialize PO remaining_cents = amount_cents
    (local.set $j (i32.const 0))
    (block $init_done
      (loop $init_loop
        (br_if $init_done (i32.ge_u (local.get $j) (local.get $po_count)))
        (local.set $po_addr (i32.add (local.get $po_ptr) (i32.mul (local.get $j) (i32.const 32))))
        (i64.store offset=16 (local.get $po_addr) (i64.load offset=8 (local.get $po_addr)))
        (local.set $j (i32.add (local.get $j) (i32.const 1)))
        (br $init_loop)
      )
    )

    ;; 2. Process each invoice in deterministic order
    (local.set $i (i32.const 0))
    (block $inv_done
      (loop $inv_loop
        (br_if $inv_done (i32.ge_u (local.get $i) (local.get $inv_count)))
        (local.set $inv_addr (i32.add (local.get $inv_ptr) (i32.mul (local.get $i) (i32.const 32))))
        (local.set $vendor_id (i32.load offset=4 (local.get $inv_addr)))
        (local.set $po_id (i32.load offset=8 (local.get $inv_addr)))
        (local.set $key_id (i32.load offset=12 (local.get $inv_addr)))
        (local.set $amt (i64.load offset=16 (local.get $inv_addr)))
        (local.set $inv_date (i32.load offset=24 (local.get $inv_addr)))

        (local.set $tot_inv_cents (i64.add (local.get $tot_inv_cents) (local.get $amt)))

        ;; 2a. Exact duplicate check (vendor_id + inv_key_id + i64 amount_cents)
        (local.set $is_dup (i32.const 0))
        (local.set $k (i32.const 0))
        (block $dup_done
          (loop $dup_loop
            (br_if $dup_done (i32.ge_u (local.get $k) (local.get $i)))
            (local.set $cmp_addr (i32.add (local.get $inv_ptr) (i32.mul (local.get $k) (i32.const 32))))
            (if
              (i32.and
                (i32.eq (i32.load offset=12 (local.get $cmp_addr)) (local.get $key_id))
                (i32.and
                  (i32.eq (i32.load offset=4 (local.get $cmp_addr)) (local.get $vendor_id))
                  (i64.eq (i64.load offset=16 (local.get $cmp_addr)) (local.get $amt))
                )
              )
              (then
                (local.set $is_dup (i32.const 1))
                (br $dup_done)
              )
            )
            (local.set $k (i32.add (local.get $k) (i32.const 1)))
            (br $dup_loop)
          )
        )

        (if (local.get $is_dup)
          (then
            (i32.store offset=28 (local.get $inv_addr) (i32.const 3))
            (local.set $cnt_dup (i32.add (local.get $cnt_dup) (i32.const 1)))
            (local.set $dup_inv_cents (i64.add (local.get $dup_inv_cents) (local.get $amt)))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $inv_loop)
          )
        )

        ;; 2b. Locate matching PO by exact po_id (>= 0) and exact vendor_id
        (local.set $found_idx (i32.const -1))
        (if (i32.ge_s (local.get $po_id) (i32.const 0))
          (then
            (local.set $j (i32.const 0))
            (block $po_done
              (loop $po_loop
                (br_if $po_done (i32.ge_u (local.get $j) (local.get $po_count)))
                (local.set $po_addr (i32.add (local.get $po_ptr) (i32.mul (local.get $j) (i32.const 32))))
                (if
                  (i32.and
                    (i32.eq (i32.load offset=0 (local.get $po_addr)) (local.get $po_id))
                    (i32.eq (i32.load offset=4 (local.get $po_addr)) (local.get $vendor_id))
                  )
                  (then
                    (local.set $found_idx (local.get $j))
                    (br $po_done)
                  )
                )
                (local.set $j (i32.add (local.get $j) (i32.const 1)))
                (br $po_loop)
              )
            )
          )
        )

        (if (i32.lt_s (local.get $found_idx) (i32.const 0))
          (then
            (i32.store offset=28 (local.get $inv_addr) (i32.const 4))
            (local.set $cnt_unmatched (i32.add (local.get $cnt_unmatched) (i32.const 1)))
            (local.set $unmatched_inv_cents (i64.add (local.get $unmatched_inv_cents) (local.get $amt)))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $inv_loop)
          )
        )

        (local.set $po_addr (i32.add (local.get $po_ptr) (i32.mul (local.get $found_idx) (i32.const 32))))
        (local.set $po_date (i32.load offset=24 (local.get $po_addr)))

        ;; 2c. Enforce date window when both PO and invoice have dates
        (if
          (i32.and
            (i32.ne (local.get $po_date) (i32.const -2147483648))
            (i32.ne (local.get $inv_date) (i32.const -2147483648))
          )
          (then
            (local.set $day_delta (i32.sub (local.get $inv_date) (local.get $po_date)))
            (if
              (i32.or
                (i32.lt_s (local.get $day_delta) (i32.const 0))
                (i32.gt_s (local.get $day_delta) (local.get $date_window_days))
              )
              (then
                (i32.store offset=28 (local.get $inv_addr) (i32.const 6))
                (local.set $cnt_date_flag (i32.add (local.get $cnt_date_flag) (i32.const 1)))
                (local.set $date_flag_inv_cents (i64.add (local.get $date_flag_inv_cents) (local.get $amt)))
                (local.set $i (i32.add (local.get $i) (i32.const 1)))
                (br $inv_loop)
              )
            )
          )
        )

        ;; 2d. Compare i64 invoice amount to PO remaining_cents & original amount
        (local.set $po_amt (i64.load offset=8 (local.get $po_addr)))
        (local.set $po_rem (i64.load offset=16 (local.get $po_addr)))
        (local.set $diff (i64.sub (local.get $amt) (local.get $po_rem)))
        (local.set $abs_diff
          (select (i64.sub (i64.const 0) (local.get $diff)) (local.get $diff) (i64.lt_s (local.get $diff) (i64.const 0)))
        )

        (if (i64.eq (local.get $diff) (i64.const 0))
          (then
            (if (i64.eq (local.get $po_rem) (local.get $po_amt))
              (then
                (i32.store offset=28 (local.get $inv_addr) (i32.const 0))
                (local.set $cnt_exact (i32.add (local.get $cnt_exact) (i32.const 1)))
              )
              (else
                (if (i32.and (i32.eq (local.get $allow_split_po) (i32.const 1)) (i64.gt_s (local.get $po_rem) (i64.const 0)))
                  (then
                    (i32.store offset=28 (local.get $inv_addr) (i32.const 2))
                    (local.set $cnt_split (i32.add (local.get $cnt_split) (i32.const 1)))
                  )
                  (else
                    (i32.store offset=28 (local.get $inv_addr) (i32.const 1))
                    (local.set $cnt_var_ok (i32.add (local.get $cnt_var_ok) (i32.const 1)))
                  )
                )
              )
            )
            (local.set $tot_po_cents (i64.add (local.get $tot_po_cents) (local.get $amt)))
            (local.set $matched_inv_cents (i64.add (local.get $matched_inv_cents) (local.get $amt)))
            (i64.store offset=16 (local.get $po_addr) (i64.const 0))
          )
          (else
            (if
              (i32.and
                (i32.eq (local.get $allow_split_po) (i32.const 1))
                (i32.and (i64.gt_s (local.get $po_rem) (local.get $amt)) (i64.gt_s (local.get $amt) (i64.const 0)))
              )
              (then
                ;; Partial / split PO shipment consuming part of remaining balance
                (i32.store offset=28 (local.get $inv_addr) (i32.const 2))
                (i64.store offset=16 (local.get $po_addr) (i64.sub (local.get $po_rem) (local.get $amt)))
                (local.set $tot_po_cents (i64.add (local.get $tot_po_cents) (local.get $amt)))
                (local.set $matched_inv_cents (i64.add (local.get $matched_inv_cents) (local.get $amt)))
                (local.set $cnt_split (i32.add (local.get $cnt_split) (i32.const 1)))
              )
              (else
                ;; Variance (within or over tolerance)
                (if (i64.le_s (local.get $abs_diff) (local.get $tol_cents))
                  (then
                    (i32.store offset=28 (local.get $inv_addr) (i32.const 1))
                    (local.set $cnt_var_ok (i32.add (local.get $cnt_var_ok) (i32.const 1)))
                  )
                  (else
                    (i32.store offset=28 (local.get $inv_addr) (i32.const 5))
                    (local.set $cnt_var_flag (i32.add (local.get $cnt_var_flag) (i32.const 1)))
                  )
                )
                (local.set $tot_po_cents (i64.add (local.get $tot_po_cents) (local.get $po_rem)))
                (local.set $tot_var_cents (i64.add (local.get $tot_var_cents) (local.get $diff)))
                (local.set $matched_inv_cents (i64.add (local.get $matched_inv_cents) (local.get $amt)))
                (i64.store offset=16 (local.get $po_addr) (i64.const 0))
              )
            )
          )
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $inv_loop)
      )
    )

    ;; 3. Store 88-byte summary
    (i64.store offset=0 (local.get $out_ptr) (local.get $tot_inv_cents))
    (i64.store offset=8 (local.get $out_ptr) (local.get $tot_po_cents))
    (i64.store offset=16 (local.get $out_ptr) (local.get $tot_var_cents))
    (i64.store offset=24 (local.get $out_ptr) (local.get $matched_inv_cents))
    (i64.store offset=32 (local.get $out_ptr) (local.get $dup_inv_cents))
    (i64.store offset=40 (local.get $out_ptr) (local.get $unmatched_inv_cents))
    (i64.store offset=48 (local.get $out_ptr) (local.get $date_flag_inv_cents))
    (i32.store offset=56 (local.get $out_ptr) (local.get $cnt_exact))
    (i32.store offset=60 (local.get $out_ptr) (local.get $cnt_var_ok))
    (i32.store offset=64 (local.get $out_ptr) (local.get $cnt_var_flag))
    (i32.store offset=68 (local.get $out_ptr) (local.get $cnt_split))
    (i32.store offset=72 (local.get $out_ptr) (local.get $cnt_dup))
    (i32.store offset=76 (local.get $out_ptr) (local.get $cnt_unmatched))
    (i32.store offset=80 (local.get $out_ptr) (local.get $cnt_date_flag))
    (i32.store offset=84 (local.get $out_ptr) (i32.const 0))

    (i32.add
      (i32.add
        (i32.add (local.get $cnt_exact) (local.get $cnt_var_ok))
        (i32.add (local.get $cnt_var_flag) (local.get $cnt_split))
      )
      (i32.add
        (i32.add (local.get $cnt_dup) (local.get $cnt_unmatched))
        (local.get $cnt_date_flag)
      )
    )
  )
)
